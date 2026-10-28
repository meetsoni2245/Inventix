# Inventix organization model

Status: architecture draft for review. This document describes current source behavior, decisions confirmed for the target, and proposals that still need product or security approval. It does not describe an implemented multi-tenant system.

## Verified current behavior

- The API uses Express, Drizzle ORM, and SQLite (`better-sqlite3`).
- The current schema in [`apps/api/src/db/schema.ts`](../../apps/api/src/db/schema.ts) contains `users`, nine business tables, and additive organization, membership, location, and organization audit-event tables. There are no invitation tables or organization/member routes.
- Users have a global `role` column. The application role values are `user`, `staff`, and `admin` in [`apps/api/src/modules/users/roles.ts`](../../apps/api/src/modules/users/roles.ts).
- Registration creates a `user` in [`apps/api/src/modules/auth/service.ts`](../../apps/api/src/modules/auth/service.ts). The authenticated request identity is loaded from the user record by [`apps/api/src/middleware/auth.ts`](../../apps/api/src/middleware/auth.ts).
- Business repositories and routes currently operate on globally scoped records. An internal membership service supports scoped membership lookup and Owner-authorized role/removal operations, but no route exposes it and authentication does not establish organization context.
- `users.is_active` defaults existing accounts to active; authentication rejects disabled or invalid account states. No account-disablement workflow currently exists.
- The current inventory model permits one row per product, and the current product, supplier, purchasing, sales, returns, forecasting, and replenishment models have no organization or location ownership columns.

These are static source findings. Existing database records, migration application state, and deployment topology have not been inspected.

## Confirmed decisions

- Inventix is intended to become a multi-tenant retail SaaS for independent retailers and retail chains.
- One user may belong to multiple organizations.
- The location model must be flexible enough to support branches and warehouses.
- The catalog is hybrid: operational products belong to an organization, while optional shared product references may exist.
- The existing stack includes Express, Drizzle ORM, and SQLite.
- Existing user roles must be preserved; no automatic or silent role remapping is approved.
- No existing record may be assumed to belong to a particular organization.
- Organization membership roles are `Owner`, `Manager`, and `Staff`; there is no `Viewer` role. Only active Owners may assign or change membership roles. Managers and Staff cannot grant or elevate membership privileges, and no member may promote themselves. The last active Owner must be protected.
- Membership and ownership changes must be auditable. These are approved policy requirements; the audit design and implementation remain to be specified.
- Preserve the existing global role values `user`, `staff`, and `admin`. Do not map them silently to membership roles. A global `admin` has no automatic organization membership or ownership; preserve existing global-admin semantics while reviewing actual authorization behavior and preventing unintended tenant access.
- Organization authorization requires an explicitly valid membership and permission check. Revalidate membership and permissions server-side; do not rely on stale JWT role claims. Unknown or invalid authorization states fail closed.

## Proposed conceptual model

The following is a design proposal, not a final schema:

### Identity and membership

- Keep `users` as the global identity/account table. A user may have zero or more organization memberships.
- Add an `organizations` entity representing the tenant boundary: an independent business or retail chain.
- The schema foundation includes `organization_memberships` linking users to organizations. It enforces at most one active membership per `(organization_id, user_id)` while preserving removed membership history. The approved membership roles are `Owner`, `Manager`, and `Staff`, with no `Viewer` role. Membership removal ends organization access; rejoining requires a fresh invitation and acceptance.
- Only active Owners may assign or change membership roles. Managers and Staff cannot grant or elevate membership privileges; self-promotion is prohibited, and the last eligible active Owner must be protected. Active Owners may invite any membership role; Managers may invite Staff only; Staff cannot invite. Only Owners may remove active members. The current service denies self-removal provisionally. Its eligible-Owner check requires an active membership and an account with `is_active = 1`; governance edge cases remain open.
- Resolve the selected organization from a verified membership on the server. A client may request an organization context, but that identifier is only a selector: the server must verify active membership and permissions on every request.
- Keep existing global `user`, `staff`, and `admin` values intact during migration. Do not treat them as organization roles by inference. Global `admin` does not automatically grant membership or ownership. Preserve its existing global semantics, subject to review of actual authorization behavior and safeguards against unintended tenant access.
- Keep platform permissions separate from tenant membership permissions and tenant ownership. Do not use a tenant membership role as a substitute for a platform permission.
- Revalidate membership and permissions server-side rather than trusting stale JWT role claims. Validate tenant scope and resource relationships before access or mutation. Unknown or invalid authorization states fail closed.
- Membership and ownership changes must be auditable. Audit event coverage, integrity, access, and retention remain design questions under D13.

### Conceptual relationships (proposed, not a physical schema)

```text
users -> organization_memberships -> organizations -> locations

organizations -> operational_products -> inventory / sales / stock movements
                                      \-> purchase, return, forecast and replenishment records

shared product references (optional) -> referenced by organization-owned operational products
```

The diagram expresses intended ownership relationships only. It does not decide table names beyond illustrative terms, keys, cardinality beyond the confirmed many-to-many user/organization relationship, or an approved physical schema.

### Locations

- Add an organization-owned `locations` entity for physical or logical stock locations.
- Model both branches and warehouses as location kinds. Whether a location may have a parent, whether warehouses serve multiple branches, and whether “branch” is a location subtype or a separate business entity remain open.
- A selected location must belong to the already-authorized organization. Location selection must not itself grant access.
- Membership permissions and optional location grants are separate concepts. Whether location grants are adopted, and whether organization-wide permissions apply to current and future locations, remain policy decisions.
- Organization-wide versus assigned-location access remains unresolved. If adopted, location grants must be explicit records tied to a membership and a location in the same organization.
- Branch/warehouse hierarchy and shared warehouse governance remain unresolved.

### Product catalog

- Model operational products as organization-owned records. Product price and other organization-specific attributes should not be assumed to be global.
- If shared references are needed, model them separately from operational products. An organization-owned product may optionally reference a shared catalog record; shared reference records must not carry tenant-specific stock, prices, sales, or customer data.
- Keep organization-specific SKU/barcode uniqueness separate from any shared catalog identifiers. Final uniqueness rules require product and retail workflow decisions.

### Authorization and trusted context

- Use an explicit authorization context derived from verified identity, active organization membership, and any required location grants.
- Pass that context explicitly into services and repositories; avoid mutable process-global tenant state.
- Scope reads, list operations, updates, deletes, and related-record validation. For a write that references a product, supplier, purchase order, or location, verify that every referenced entity belongs to the same permitted scope within the same transaction as the mutation where practical.
- Keep platform administration, organization administration, and location operations as separate permission domains.

### Database and isolation

- SQLite has no native PostgreSQL row-level security. SQLite constraints and application authorization are not RLS.
- The initial target can use application-enforced isolation with tenant-aware keys, constraints, and scoped data access. If PostgreSQL is later adopted, native RLS may be evaluated as additional defense in depth.
- D10 confirms shared SQLite with application-enforced isolation for the college prototype/demo only. This is not production approval. Production persistence/isolation strategy remains open pending workload, topology, availability, recovery, isolation, budget, and operational evidence.

The entity scope and related-record constraints are detailed in [TENANCY_SCOPE_MATRIX.md](./TENANCY_SCOPE_MATRIX.md). The proposed authorization pipeline and permission boundaries are in [AUTHORIZATION_MATRIX.md](./AUTHORIZATION_MATRIX.md). Migration gates and ownership reconciliation are in [MIGRATION_PLAN.md](./MIGRATION_PLAN.md).

The approved membership lifecycle, invitation, authorization, audit, notification, and rate-limit design is consolidated in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). It distinguishes approved policy from the schema and internal-service milestones and open implementation blockers.

## Onboarding proposal

The current public registration flow creates a global low-privilege user and does not create an organization or membership. A tenant onboarding flow therefore needs an explicit design.

Invitation-based onboarding cannot establish the first Owner without an already-authorized Owner. The repository's existing global-admin provisioning command changes only a global role and does not establish tenant authority. Authenticated user self-service creation would grant new Owner authority and is not approved. No model is selected; the authority to initiate organization creation and appoint its first Owner is unresolved. Public registration must not implicitly grant organization ownership, admin membership, or platform-admin privileges. See [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md#d1-organization-creation-and-first-owner-provisioning) and the proposed [ORGANIZATION_ONBOARDING_DECISIONS.md](../security/ORGANIZATION_ONBOARDING_DECISIONS.md).

## Unresolved decisions

The shared architecture decision register below is intentionally repeated across the architecture documents so unresolved items have consistent names. No owner, deadline, or approval is implied.

1. **D1 — Organization onboarding and first-owner assignment (unresolved):** decide who may initiate organization creation, who may become the first Owner, and how that authority is established. Existing global roles and account registration do not grant this authority.
2. **D2 — Membership lifecycle and recovery (policy decided; implementation details open):** approved lifecycle/invitation rules and the service's provisional self-removal/eligible-Owner behavior are documented in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). Organization creation/first-Owner provisioning, invitations, account-disablement workflow, invitation revocation authority beyond required automatic revocation, and exceptional recovery details remain open.
3. **D3 — Tenant role/permission model (partially decided):** approved membership roles are Owner, Manager, and Staff (no Viewer); only active Owners may assign/change roles; no self-promotion; protect the last eligible active Owner; membership/ownership changes are auditable. Active Owners may invite any membership role, Managers may invite Staff only, Staff cannot invite, and only Owners may remove active members. Other operational permissions are only a proposed baseline; sensitive reporting, location permissions, and endpoint-level permissions remain open.
4. **D4 — Legacy role semantics (partially decided):** preserve global `user`, `staff`, and `admin` without silent mapping; global admin grants no automatic membership or ownership. Preserve existing global-admin semantics, subject to authorization review and safeguards against unintended tenant access. Organization access still requires valid membership and permission checks.
5. **D5 — Organization-wide versus location-specific grants:** define inheritance and treatment of future locations.
6. **D6 — Branch/warehouse hierarchy and shared warehouses:** relationship, parentage, and governance.
7. **D7 — Inventory transfer, reservation, and in-transit rules:** define stock movement lifecycle and invariants.
8. **D8 — Catalog governance and SKU/barcode uniqueness:** shared-reference owner and uniqueness scope.
9. **D9 — Supplier sharing:** tenant supplier relationship versus any shared directory.
10. **D10 — Persistence isolation strategy (partially decided):** shared SQLite with application-enforced isolation for the college prototype/demo only; not production approval. Production strategy remains open and requires evidence-based review.
11. **D11 — Legacy ownership reconciliation:** authoritative evidence, unresolved data, and exposure criteria.
12. **D12 — AI data use:** cross-tenant reuse/training, retention, and deletion.
13. **D13 — Audit and platform support:** sensitive-event coverage, integrity/access/retention, and controlled support access.
