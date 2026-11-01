# Inventix authorization matrix

Status: architecture draft for review. Current behavior is verified from source. Target permissions are proposals, not implemented policy. The existence of current global roles does not answer what those roles should mean in a multi-organization system.

## Current behavior (verified)

- `users.role` is global text; application values are `user`, `staff`, and `admin` in [`apps/api/src/modules/users/roles.ts`](../../apps/api/src/modules/users/roles.ts).
- Registration assigns `user`; login returns a JWT. Authentication verifies the token subject and loads the current user and role from the database in [`apps/api/src/middleware/auth.ts`](../../apps/api/src/middleware/auth.ts).
- All business routers are mounted behind authentication in [`apps/api/src/routes/index.ts`](../../apps/api/src/routes/index.ts), but those routers do not establish organization membership or location scope.
- User-management policy is global: self-or-admin read/update and admin-only non-self delete are implemented in [`apps/api/src/modules/users/policy.ts`](../../apps/api/src/modules/users/policy.ts), with admin listing/deletion route checks in [`apps/api/src/modules/users/routes.ts`](../../apps/api/src/modules/users/routes.ts).
- The schema contains additive organization/membership foundations and an internal service for membership lookup, Owner-authorized role changes, and Owner-authorized member removal. No routes expose these operations. The service rechecks account/membership state and writes audit events transactionally.
- Authentication rejects users whose `is_active` value is not exactly `1`. The account-disablement workflow is not implemented.
- The business schema and repositories have no organization or location boundary. Authenticated users are not divided into business permissions by role in the current business routes.
- No tenant or location isolation, nor native PostgreSQL RLS, is implemented.

## Confirmed decisions

- A user can belong to multiple organizations.
- Organization-level and location-level authorization are required in the target.
- Existing `user`, `staff`, and `admin` roles must not be silently remapped.
- Tenant selection must not be treated as proof of membership. The source architecture has no current active-tenant model.
- Organization membership roles are `Owner`, `Manager`, and `Staff`; there is no `Viewer` role. Only active Owners may assign or change membership roles. Managers and Staff cannot grant or elevate membership privileges, no self-promotion is allowed, and the last active Owner must be protected.
- For the tenant purchase-order workflow, the selected endpoint policy is Owner/Manager write access (create, update, receive, delete) and Staff read-only. This decision applies only to purchase orders and does not settle permissions for other business modules.
- Membership and ownership changes must be auditable. Audit coverage, integrity, access, and retention remain design questions under D13.
- Preserve global role values `user`, `staff`, and `admin` without mapping them to membership roles. Global `admin` does not automatically confer tenant membership or ownership. Preserve existing global-admin semantics, subject to review of actual authorization behavior and prevention of unintended tenant access.
- Organization authorization requires an explicit valid membership and permission check. Revalidate membership and permissions server-side; stale JWT role claims are not authority. Validate tenant scope and resource relationships, and fail closed for unknown or invalid authorization states.

The approved D2 lifecycle and invitation baseline, including the schema and internal-service milestones and unresolved details, is documented in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md).

## Proposed authorization context

For each tenant-owned operation, use this fail-closed pipeline and derive an immutable request-scoped context:

1. **Authenticate actor:** establish identity from verified credentials and trusted server-side identity state.
2. **Resolve organization:** validate the requested organization against an active membership on every protected request.
3. **Evaluate organization permission:** check the permission required for the requested operation.
4. **Resolve location:** where applicable, validate the location belongs to the organization and authorize access under the approved location-grant policy.
5. **Execute scoped operation:** use that context for the tenant-scoped service and repository operation, including related-record validation.

If identity, membership, permission, or required scope cannot be established, deny by default. Pass context explicitly from middleware/controller to service and repository methods. Do not store it in mutable process-global state or accept body/query role, user, organization, or location values as authority. A client-supplied organization/location selector is only a selector and must be checked against membership and permission before data access.

## Proposed resource/action matrix

Legend: **Required** means the authorization check must exist in the target. **Policy TBD** means the permission assignment is unresolved and must not be inferred from a legacy role.

| Resource/action | Required scope | Proposed decision point | Role assignment |
|---|---|---|---|
| View organization profile/settings | Organization | Active membership and a read permission | Policy TBD |
| Change organization settings | Organization | Active membership and a settings-management permission | Policy TBD |
| Assign/change membership role | Organization | Active Owner authorization; reject self-promotion and protect the last active Owner | Active Owners only (approved); operation details and recovery policy remain open |
| Invite members | Organization | Active Owner may invite Owner/Manager/Staff; active Manager may invite Staff only; Staff cannot invite | Approved D2/D3 policy |
| Remove an active member | Organization | Active Owner only; require reason, preserve history, protect last eligible active Owner | Approved D2 policy; self-removal remains open |
| View user’s own global profile | User identity | Self policy | Existing implementation already has self profile support |
| Read/update another user’s global profile | User identity | Separate platform-admin operation only, if required | Preserve existing global `admin` semantics; review actual behavior and do not infer tenant access |
| View product catalog | Organization; shared references read-only under separate policy | Verify membership, then scope operational products to organization | Policy TBD |
| Create/update/delete operational products | Organization | Product-management permission; ensure shared reference cannot become tenant-owned by mutation | Policy TBD |
| View inventory | Organization + location | Membership plus location access; scope query | Policy TBD |
| Adjust inventory / receive stock | Organization + location | Inventory-adjustment permission; validate product/location scope transactionally | Policy TBD |
| Create/view sales | Organization + location | Sales permission; scope reads and validate product/location | Policy TBD |
| View/create stock events | Organization + location | Movement permission; ensure event matches authorized movement and source | Policy TBD |
| Manage suppliers | Organization | Verify supplier and related records belong to organization | Policy TBD |
| Create/update/delete purchase orders | Organization | Verify active membership and supplier/product ownership within the write transaction | Owner/Manager (selected for tenant PO workflow) |
| Read purchase orders | Organization | Verify active membership and scope every query by supplier and product ownership | Owner/Manager/Staff |
| Receive purchase order | Organization; destination location when supported | Verify write permission and supplier/product/inventory scope within the atomic receipt transaction | Owner/Manager (selected for tenant PO workflow) |
| Create/process returns | Organization + processing location and agreed original sale | Return permission; validate source transaction and product scope | Policy TBD |
| View/generate forecast | Organization or location aggregation | Forecast permission; select only authorized data at requested aggregation level | Policy TBD |
| Create/execute replenishment | Organization + destination location | Replenishment permission; separate advisory recommendation from stock/purchase mutation | Policy TBD |
| Request AI analysis | Same scope as input data | Authorize before source reads and before calling AI service | Policy TBD |
| Export/download/upload/job artifact (if added) | Organization and possibly location | Authorize both creation and retrieval; enforce scoped ownership and expiry | Policy TBD |
| Platform administration/support | Platform/system | Separate controlled system permission, audited and independent of tenant membership | Preserve existing global `admin` semantics and review actual behavior; no automatic tenant membership/ownership. Platform support policy remains open under D13 |

This matrix intentionally does not assign global `user`, `staff`, or `admin` to the proposed tenant permissions. Doing so would silently map global roles into membership roles. The approved membership-role policy is distinct from the proposed operational permission baseline below; endpoint-level assignments remain open.

## Proposed operational permission baseline (not finalized)

The following is a starting proposal for permission areas, not an approved role-to-endpoint matrix:

- **Owner:** organization ownership and role-assignment authority, subject to the approved last-active-Owner protection.
- **Manager:** invitation authority is approved for Staff invitations only; member removal is not permitted. Other day-to-day organization operations remain unsettled.
- **Staff:** cannot invite members. Other operational access is not settled.

Sensitive reporting access, location permissions and inheritance, and detailed endpoint permissions remain open. Do not implement inferred permissions from these role labels. Approve and document those decisions before enforcing the relevant operations.

## Enforcement requirements (proposal)

- Authenticate and revalidate membership and authorization on every protected request before calling business services. Do not treat stale JWT role claims as authorization. Define safeguards for membership revocation and permission changes during sensitive or long-running operations; lifecycle and race-handling policy remain open under D2.
- Deny by default whenever actor identity, active membership, permission, or required resource scope is missing, stale, ambiguous, or invalid.
- Validate organization/location scope and every referenced resource relationship before data access or mutation. Client-supplied identifiers are selectors, not authority.
- Enforce the approved Owner-only role-assignment rule, prohibit self-promotion, protect the last active Owner, and emit auditable membership/ownership change events. The event design remains open under D13.
- Define whether an organization-wide permission applies to all current locations and automatically to future locations. Do not implement implicit inheritance until this policy is explicit.
- Apply object-level authorization to direct ID access and every list/search endpoint. Tenant filtering in the frontend is not security.
- Scope repository operations themselves, not just controller prechecks. List/search/read/update/delete operations and mutation predicates must include verified scope.
- For multi-record writes, validate related records and perform authorization-sensitive mutation atomically where feasible.
- Ensure a guessed identifier from another tenant does not reveal whether the resource exists; define a consistent not-found/forbidden response policy.
- Verify every related product, supplier relationship, location, source sale/line, or purchase order belongs to the authorized organization and relevant location. Evaluate tenant-aware relational constraints in addition to application checks.
- Keep platform administration/support separate from tenant membership, controlled, and audited. Public registration must not grant tenant ownership or platform authority.
- Protect membership revocation and permission changes during sensitive operations with an explicitly designed consistency/transaction policy.
- SQLite does not provide PostgreSQL RLS. Do not claim database-native row-level security; application authorization and SQLite relational constraints have distinct roles.

### AI isolation requirements (proposal)

- Authorize access to the source data before reading it.
- Scope generated outputs and every output retrieval to the same authorized organization/location aggregation.
- Ensure future caches, artifacts, uploads, exports, jobs, and persisted results cannot cross tenant boundaries; include scope in ownership and retrieval checks, not just cache keys.
- Keep model training, data reuse, retention, and deletion policy unresolved until approved.

### Auditability requirements (proposal)

- Identify security-sensitive tenant and platform actions requiring audit events. Candidate categories include membership/permission changes, platform support access, sensitive data exports, and consequential inventory/procurement/return operations; final coverage is not decided here.
- Where appropriate, record actor, action, target, tenant context, timestamp, and outcome without recording secrets or unnecessary private payloads.
- Define audit integrity/tamper resistance, access control, retention, and deletion rules before implementation.

### Authorization test requirements (proposal)

Tests should exercise actual route/service/repository boundaries and include:

- Cross-tenant and cross-location guessed identifiers.
- List/search disclosure and direct reads.
- Related-record ID substitution.
- Membership revocation and permission changes.
- Concurrent authorization-sensitive writes.
- AI input scope and output/retrieval scope.
- Platform privilege boundaries and registration/onboarding boundaries.

Do not treat a policy-helper unit test alone as proof that routes and data access are protected.

## Unresolved policy decisions

The unresolved items below use the same names in [ORGANIZATION_MODEL.md](./ORGANIZATION_MODEL.md), [TENANCY_SCOPE_MATRIX.md](./TENANCY_SCOPE_MATRIX.md), and [MIGRATION_PLAN.md](./MIGRATION_PLAN.md). D3 and D4 contain confirmed policy plus explicitly open details; other listed decisions remain unresolved. No owner, deadline, or additional approval is implied.

1. **D1 — Organization onboarding and first-owner assignment (unresolved):** decide who may initiate organization creation, who may become the first Owner, and how that authority is established. Existing global roles and account registration do not grant this authority.
2. **D2 — Membership lifecycle and recovery (policy decided; implementation details open):** invitation, acceptance, expiry, revocation, removal, account disablement, organization suspension, audit, and notification requirements are documented in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). Self-removal is denied provisionally; first-Owner provisioning, invitation implementation, account-disablement workflow, invitation revocation authority beyond automatic revocation, and exceptional recovery details remain open.
3. **D3 — Tenant role/permission model (partially decided):** Owner/Manager/Staff membership roles; no Viewer; active Owners alone assign/change roles; no self-promotion; protect last eligible active Owner; audit membership/ownership changes. Active Owners may invite any membership role, Managers may invite Staff only, Staff cannot invite, and only Owners may remove active members. Other operational permissions remain proposed, not final; sensitive reporting, location permissions, and endpoint-level permissions remain open.
4. **D4 — Legacy role semantics (partially decided):** preserve global `user`, `staff`, and `admin` without mapping them to membership roles; global admin grants no automatic membership/ownership. Preserve global-admin semantics subject to authorization review and safeguards against tenant access. Organization access requires explicit valid membership and permission checks.
5. **D5 — Organization-wide versus location-specific grants**
6. **D6 — Branch/warehouse hierarchy and shared warehouses**
7. **D7 — Inventory transfer, reservation, and in-transit rules**
8. **D8 — Catalog governance and SKU/barcode uniqueness**
9. **D9 — Supplier sharing**
10. **D10 — Persistence isolation strategy (partially decided):** shared SQLite with application-enforced isolation for the college prototype/demo only; not production approval. Production strategy and operational requirements remain open.
11. **D11 — Legacy ownership reconciliation**
12. **D12 — AI data use**
13. **D13 — Audit and platform support**
