# Inventix tenancy scope matrix

Status: architecture draft for review. “Current scope” is derived from the inspected source schema and code. “Target scope” is a proposal based on the confirmed multi-tenant direction and must not be interpreted as implemented behavior.

## Scope vocabulary

- **Global identity:** account data not inherently owned by one organization; access to organization resources still requires membership.
- **Organization-owned:** belongs to one tenant/retail business.
- **Location-scoped:** belongs to a specific branch, warehouse, or other agreed stock/sales location within an organization.
- **Shared reference:** optional non-operational catalog/reference data shared without tenant-specific operational state.
- **Undecided:** ownership or aggregation canno`t be determined from current code or confirmed decisions.

The target scope and authorization context in this matrix must align with [AUTHORIZATION_MATRIX.md](./AUTHORIZATION_MATRIX.md): authorize the organization membership first, then apply organization permission and any applicable location grant before data access. A location selector does not grant access. Approved D3/D4 policy is summarized below; this matrix does not finalize endpoint permissions or location-grant policy.

## Approved authorization policy (D3 and D4)

- Organization membership roles are `Owner`, `Manager`, and `Staff`; there is no `Viewer` role.
- Only active Owners may assign or change organization membership roles. Managers and Staff cannot grant or elevate membership privileges. Self-promotion is prohibited, and the last active Owner must be protected.
- Membership and ownership changes must be auditable. Audit event design and implementation remain open under D13.
- Preserve global roles `user`, `staff`, and `admin` without silently mapping them to membership roles. Global `admin` does not automatically grant organization membership or ownership. Preserve existing global-admin semantics, subject to reviewing actual authorization behavior and preventing unintended tenant access.
- Organization authorization requires explicit valid membership and permission checks. Membership and permissions must be revalidated server-side; stale JWT role claims are not authority. Validate tenant scope and resource relationships. Unknown or invalid authorization states fail closed.
- These policy statements do not infer ownership for historical records.

The D2 lifecycle, invitation, authorization, audit, notification, and rate-limit design is detailed in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). The schema and internal membership-service milestones do not scope existing business tables or enable tenant access.

## Organization onboarding and first Owner (D1 unresolved)

The schema can represent an organization with no membership and has no cross-table constraint requiring an Owner; no creation route or bootstrap service exists. Do not create organizations through an unapproved internal, platform-admin, or public flow. The authority to initiate organization creation and appoint the first Owner is unresolved; invitation-based onboarding cannot bootstrap an organization without an existing authorized Owner. The implementation blocker and a proposed atomic service contract are documented in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md#d1-organization-creation-and-first-owner-provisioning).

## Existing entity matrix

| Existing entity/table | Verified current model and scope | Proposed target scope | Notes / decisions needed |
|---|---|---|---|
| `users` | Global identity with name, email, password hash, global text role, and `is_active` account-eligibility flag. | Global identity; connect to organizations through memberships. | Preserve existing global roles without silent mapping; account eligibility is checked server-side. No disablement workflow exists. See partially decided D4 in the register. |
| `products` | Global product row; SKU and barcode are globally unique. | Organization-owned operational product; optional reference to a shared product record. | Decide whether SKU/barcode uniqueness is per organization and whether shared catalog matching is needed. |
| `inventory` | One row per product globally (`product_id` unique); quantity, reserved quantity, reorder level. | Organization + location + organization-owned product balance. | Define balance identity (including unit if applicable), uniqueness, and how location and product organization consistency is enforced. Reconcile historic quantity without inventing a location. |
| `sales` | Product-linked quantity and prices with timestamps; no receipt/order, actor, or location. | Organization + location; future transaction/receipt header and lines are a proposal. | Decide header/line model, actor attribution, customer data, currency/tax, immutable financial snapshots, and treatment of historical rows without location/actor. |
| `stock_events` | Product-linked event type, quantity, reason, timestamp; no actor, source document, or location. | Organization + relevant source/destination location(s), product, and source document where applicable. | Define movements, transfer states, source/destination, in-transit behavior, idempotency, actor attribution, and treatment of historical unattributed events. |
| `suppliers` | Global contact record with no tenant ownership or unique email. | Organization-owned supplier relationship; optional separate shared directory. | Decide whether a supplier is tenant-private, a shared directory entity, or both with separate organization-specific terms and status. Validate purchase-order references against the organization. |
| `purchase_orders` | The table has no `organization_id`. Tenant operations scope orders through both supplier and product ownership; unassigned or foreign relationships are excluded. The tenant router is opt-in and the production router retains the 503 guard. | Organization-owned order and lines; destination location/warehouse for receipt. | Supplier/product ownership checks and the Owner/Manager-write, Staff-read-only policy are implemented for the tenant route. Destination rules, location model, approval workflow, and broader order lifecycle remain undecided. |
| `returns` | Product, quantity, reason, status, timestamps; no sale/customer/location link. | Organization + processing location, related to an original transaction/line where applicable. | Define source-sale requirement, refunds/accounting, cross-location processing, and behavior for historical returns without source transaction or location. |
| `forecasts` | Product/date/prediction/model/confidence; no tenant, location, or run ID. | Organization or location aggregation, explicitly recorded per result/run. | Define aggregation level, provenance/model version, source window, generation time, and treatment of forecasts derived from unmapped history. |
| `replenishments` | Product recommendation/status; no tenant, location, supplier, or forecast relation. | Organization + destination location for recommendation; execution/procurement remains separately authorized. | Decide whether records are advisory or actionable, links to forecast/order/supplier, and how recommendations become approved stock/procurement actions. |

The source schema is [`apps/api/src/db/schema.ts`](../../apps/api/src/db/schema.ts). The current SQL baseline is [`apps/api/drizzle/0000_soft_sabra.sql`](../../apps/api/drizzle/0000_soft_sabra.sql). No data rows were inspected.

## Tenant foundation entities and proposed scope

The organization, membership, location, and organization audit-event tables now exist as additive schema foundations. Membership service operations are internal and are not exposed through routes. No existing business table has tenant ownership, no records were assigned to organizations, and no business route is tenant-isolated by this change.

| Entity/data | Current foundation / suggested target scope | Invariants to design |
|---|---|---|
| `organizations` | Schema exists; tenant root | Stable tenant ID; lifecycle/business identity rules remain to be defined. Organization-owned records must resolve to exactly one tenant. |
| `organization_memberships` | Schema and internal role/removal service exist; organization + global user | At most one active `(organization_id, user_id)`; preserve removed history. Approved roles are Owner, Manager, Staff (no Viewer). Active Owners alone change roles/remove members; prevent self-promotion and protect the last eligible active Owner. Routes/invitations remain absent; audit controls remain open under D13. |
| `locations` | Schema exists; organization | Every location belongs to one organization; current kinds are branch/warehouse. Parent/warehouse relationships remain unresolved. |
| Location grants (if adopted) | Membership + location within the same organization | A grant must only reference a location in the membership’s organization. Organization-wide grant semantics for existing/future locations must be explicit. |
| Shared product references (optional) | Global reference catalog | No tenant operational stock, prices, sales, or other private state in shared rows. |
| Organization products | Organization | Any shared-reference ID is optional and does not alter tenant ownership. Tenant-local SKU/barcode uniqueness must be explicitly selected. |
| Inventory balances | Organization + location + product (+ unit if applicable) | Define balance identity and uniqueness; product and location must belong to the same organization. |
| Sales/receipts and lines | Organization + location | Product/location/customer scope must agree; define transaction header/lines, actor, and immutable financial snapshots. |
| Stock movements | Organization + source/destination location(s) | Product, source, and destination must be tenant-consistent; define transfer lifecycle, in-transit state, idempotency, and historical attribution. |
| Supplier relationships / purchase orders | Organization; purchase-order destination location | Validate supplier relationship, all order lines/products, and destination location against the same organization. |
| Returns | Organization + processing location + source transaction where applicable | Validate original transaction/line, returned product, and processing location; cross-location return policy is unresolved. |
| Forecast/replenishment runs | Explicit organization/location aggregation | Never combine organizations; capture aggregation level, source window, provenance, and output authorization. |
| Tenant audit events | Organization and actor | Record security-sensitive tenant actions with target, timestamp, and outcome as appropriate; integrity, access, and retention policy unresolved. |
| Platform audit events | Platform/system scope, separate from tenant audit | Platform support/admin actions must not be represented as tenant actions alone; audit design unresolved. |
| AI request/result/cache | Same authorized scope as source data and declared aggregation | Authorize source reads first; scope outputs and retrieval, cache keys, artifacts/jobs, provenance, and retention. Training/reuse policy unresolved. |
| Export/upload/job artifacts (if introduced) | Organization and possibly location | Bind artifact metadata, download authorization, retention, and cleanup to verified scope. |

No uploads, exports, persistent AI cache, or background job implementation was found in the inspected API/AI source. This is a code-inspection result, not a statement about deployment infrastructure or future features.

## Tenant-safe relation and uniqueness principles

These are design proposals; exact keys and indexes require schema design.

1. A tenant-owned row should carry an organization reference directly or be provably scoped through a parent relation.
2. A foreign key alone does not prove tenant consistency. Prevent cross-tenant references at both the application boundary and database constraint level. Evaluate tenant-aware composite unique keys and foreign keys where supported by SQLite and the selected Drizzle/migration design; verify actual enforcement on every connection.
3. Include organization scope in natural-key uniqueness where the business permits duplicates across tenants (for example, SKU/barcode). Do not change current global uniqueness until product behavior and duplicate handling are decided.
4. Location-scoped entities must validate that location and product share the same organization. A valid standalone foreign key is not sufficient to prove tenant consistency.
5. List, search, read, update, and delete operations must include the verified scope in their predicates. A globally unique identifier is not authorization.
6. Related IDs supplied by a client are selectors, not proof of authority. Validate their membership and scope in the same transaction as consequential writes where feasible.
7. Keep any shared reference catalog explicitly separate from operational ownership; never infer sharing from today’s global tables.

## AI and derived-data isolation

### Verified current behavior

The Express AI service loads product, sales, stock-event, and inventory data using product ID from globally scoped repositories, then sends the prepared context to the AI service. This is implemented in [`apps/api/src/modules/ai/service.ts`](../../apps/api/src/modules/ai/service.ts). The Python FastAPI endpoints accept sales, stock-event, and inventory snapshots in request bodies; no tenant membership/authentication context is visible in the inspected AI routes.

### Target requirements (proposal)

- Authorize the organization and location/aggregation scope before reading source rows.
- Build AI input only from records scoped to that verified context; do not trust a caller-supplied tenant ID without membership validation.
- Include explicit scope metadata in requests and response provenance where required; do not rely on product ID alone.
- Any cache, persisted result, export, upload, or asynchronous job introduced later must carry tenant/scope and enforce authorization on retrieval.
- Decide whether model training may use tenant data, with separation, retention, consent, and deletion policies. No training-data sharing decision is confirmed.
- Authorize output access as well as input reads. A result, cache entry, artifact, or future job must not be retrievable across organizations even when generated from correctly scoped input.

## Shared architecture decision register

The unresolved items below use the same names in [ORGANIZATION_MODEL.md](./ORGANIZATION_MODEL.md), [AUTHORIZATION_MATRIX.md](./AUTHORIZATION_MATRIX.md), and [MIGRATION_PLAN.md](./MIGRATION_PLAN.md). D3 and D4 contain confirmed policy plus explicitly open details; other listed decisions remain unresolved. No owner, deadline, or additional approval is implied.

1. **D1 — Organization onboarding and first-owner assignment (unresolved):** decide who may initiate organization creation, who may become the first Owner, and how that authority is established. Existing global roles and account registration do not grant this authority. See [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md#d1-organization-creation-and-first-owner-provisioning) for the options and implementation boundary.
2. **D2 — Membership lifecycle and recovery (policy decided; implementation details open):** approved lifecycle/invitation policy and implemented provisional self-removal/eligible-Owner behavior are documented in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). Organization creation/first-Owner provisioning, invitations, account-disablement workflow, invitation revocation authority beyond automatic revocation, and exceptional recovery details remain open.
3. **D3 — Tenant role/permission model (partially decided):** Owner/Manager/Staff membership roles; no Viewer; active Owners alone assign/change roles; no self-promotion; protect last eligible active Owner; audit membership/ownership changes. Active Owners may invite any membership role, Managers may invite Staff only, Staff cannot invite, and only Owners may remove active members. Other operational permission baseline is proposed, not final; sensitive reporting, location permissions, and endpoint-level permissions remain open.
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
