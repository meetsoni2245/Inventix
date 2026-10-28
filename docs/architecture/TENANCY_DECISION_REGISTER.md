# Inventix tenancy architecture decision register

- **Status:** Proposed for owner review. None of the proposed defaults below is approved by this document or authorizes implementation.
- **Companion to:** [Tenant data ownership and isolation ADR](./TENANCY_DECISIONS_ADR.md).
- **Scope:** Catalog identity, organization governance, locations and permissions, historical data, transactions, AI/analytics, and rollout prerequisites.
- **Approval authority:** Not established. Each item lists the approval role as unresolved; do not infer that a project owner, administrator, or operator has authority to approve data, security, or production decisions.
- **Current boundary:** Business data and repositories are globally scoped in source. The API and AI business-access 503 guards must remain enabled. No live database contents or migration state were inspected for this register.

## Status and source context

The following are existing architecture directions or policy decisions recorded in the linked documents, not newly approved by this register:

- Multi-tenant retail SaaS; one user may belong to multiple organizations.
- Operational products are organization-owned; a shared reference catalog is optional.
- Existing records must not be assigned to an organization by inference.
- Membership roles are Owner, Manager, and Staff; active Owners alone assign/change membership roles; self-promotion is prohibited; the last eligible active Owner is protected. Existing global roles are not silently mapped to membership roles.
- Organization access requires current server-side membership and permission checks and fails closed.
- Shared SQLite with application-enforced tenant isolation is accepted for the college prototype/demo only. This is not production approval.
- Business access is intentionally unavailable while tenant isolation is incomplete. Organization creation/first-Owner provisioning, invitation implementation, tenant authorization middleware, and business-row ownership are not implemented.

These statements are based on [ORGANIZATION_MODEL.md](./ORGANIZATION_MODEL.md), [AUTHORIZATION_MATRIX.md](./AUTHORIZATION_MATRIX.md), [TENANCY_SCOPE_MATRIX.md](./TENANCY_SCOPE_MATRIX.md), [MIGRATION_PLAN.md](./MIGRATION_PLAN.md), and [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). They do not prove live database or deployment state.

## Independent access gates

These are separate questions; passing one does not imply the others pass:

- **Authorization:** May this authenticated actor perform this action in the requested organization and, where applicable, location scope? Verify current membership and capability server-side.
- **Resource eligibility:** Is this particular record allowed to be exposed to a tenant-facing operation or included in derived analysis? Unmapped, disputed, or otherwise unresolved records may remain ineligible even when an actor is authorized.
- **Data integrity:** Do the record's required relationships and domain invariants hold—for example, same-organization product, supplier, location, and transaction links, plus valid transaction state?

Tenant-facing access and AI/analytics require all applicable gates to pass. An organization mapping alone proves neither transaction integrity nor eligibility for exposure. A valid relationship alone does not grant actor authorization.

## Decision register

### TDR-01 — Product identity and shared catalog

- **Status:** Organization-owned operational products are an existing target direction; whether to have a shared reference catalog is unresolved.
- **Options:**
  1. One shared product row holds both reference identity and tenant-specific operational details.
  2. Each organization owns a separate operational product row; it may optionally reference a shared, non-operational product identity.
  3. Organization-owned products only, with no shared catalog.
- **Proposed default:** Option 2, with the shared reference catalog optional and deferred until a product need is established. Organizations selling the same physical item have separate operational product records. Do not make a shared catalog a prerequisite.
- **Trade-offs:** Option 1 reduces duplication but couples tenants' naming, prices, status, SKU/barcode choices, and operational lifecycle. Option 2 duplicates some descriptive data but clearly separates tenant pricing and status, inventory, sales, and reporting. Option 3 is simplest initially but offers no shared reference identity.
- **Security/data integrity:** A shared reference must not contain tenant prices, inventory, sales, customer data, or private status. Each tenant operational record and every dependent business record remains scoped to its organization. Shared reference IDs do not authorize access to an operational product.
- **Dependencies:** TDR-02 identifier semantics; TDR-05 location scope; TDR-08 transaction relationships; TDR-07 historical mapping; TDR-09 analytics.
- **Explicit approval required:** Product/catalog owner or authority is unresolved. Approve whether a shared reference is needed, what attributes it may contain, and whether two tenants' operational products may reference one shared identity.

### TDR-02 — SKU, barcode, packaging, and archived-product reuse

- **Status:** SKU-per-organization is the proposed review direction; barcode semantics and lifecycle are unresolved. Current source uses global uniqueness for SKU and barcode.
- **Options:** Global uniqueness; uniqueness per organization; uniqueness per product/packaging unit; or no uniqueness constraint for selected barcode classes with explicit ambiguity handling.
- **Proposed default:** SKU is unique within an organization, not globally. SKU normalization is not selected: case sensitivity, whitespace handling, and normalization rules require approval before applying uniqueness. Barcode semantics and uniqueness are undecided; do not enforce a barcode uniqueness rule until supported types and product/package meaning are approved. Do not permit or reject archived identifier reuse by assumption; decide whether archival retains SKU/barcode claims or permits reuse.
- **Questions requiring explicit decisions:** Which barcode types are accepted? Can one product/package have multiple codes? Do package-size variants represent separate operational products or identifiers under one product? Are codes normalized, trimmed, or case-folded? How are whitespace and formatting characters treated? Are archived identifiers reusable, and under what conditions? Does a uniqueness conflict reveal only an in-scope collision, and what response is returned?
- **Trade-offs:** Global uniqueness is simple but may reject legitimate independent retailer SKUs and may leak existence through collision responses. Per-organization uniqueness supports separate operations but requires organization-scoped lookups. A barcode may identify a trade item or packaging level; a single untyped unique field cannot safely express all such semantics.
- **Security/data integrity:** Search and conflict behavior must be scoped so another tenant's records are not disclosed. Database constraints must enforce the approved scope. Packaging variants should not silently collapse into one inventory identity. Archiving must not remove historical transaction references.
- **Dependencies:** TDR-01 operational/shared identity boundary; TDR-07 duplicate reconciliation; TDR-08 transaction history.
- **Explicit approval required:** Product/retail domain authority is unresolved. Approve SKU normalization and case/whitespace rules; supported barcode types, normalization and uniqueness scope; multiple-code and packaging-variant representation; archived identifier reuse; and collision behavior. Until decided, do not introduce new identifier semantics or tenant exposure dependent on ambiguous identifiers.

### TDR-03 — Supplier ownership and sharing

- **Status:** Organization-owned suppliers initially is a proposed review direction; supplier sharing is deferred.
- **Options:** Globally shared suppliers; organization-owned suppliers; or a shared directory plus organization-specific supplier relationships/terms.
- **Proposed default:** Organization-owned suppliers. Defer a shared directory unless cross-organization reuse becomes an approved need. This avoids implying that existing global supplier rows or contact details are public.
- **Trade-offs:** Tenant-owned rows are straightforward to authorize and allow tenant-specific terms, status, and contacts. A shared directory can reduce duplicate data but requires explicit field-level visibility, correction, and deletion governance.
- **Security/data integrity:** Supplier reads and searches must be organization-scoped. Purchase orders must reference the same organization's supplier relationship. Never infer that repeated supplier names represent the same legal entity or that a supplier is shared.
- **Dependencies:** TDR-07 purchase-order model; TDR-08 historical ownership and duplicate resolution.
- **Explicit approval required:** Product/data owner is unresolved. Approve private-only scope or a future shared-directory model, shareable attributes, matching criteria, and historical mapping rules.

### TDR-04 — Organization creation, first Owner, and duplicate organizations

- **Status:** Unresolved. No organization creation/first-Owner operation is implemented or authorized.
- **Options:** Controlled platform-assisted creation with independently approved first-Owner designation; verified self-service creation; external identity-provider group authority; or a pending/ownerless organization followed by a separately authorized appointment.
- **Proposed default:** Keep creation and first-Owner provisioning disabled until an authorized principal, independent approval path, and recovery process are approved. Do not infer this authority from global `admin`, email domain, account activity, registration, or a membership invitation. A future controlled bootstrap is a candidate, not an approved selection.
- **Identity prerequisites:** Existing account activity is not identity verification. For invitation acceptance, the existing membership design specifies an authenticated account and verified matching recipient email; email verification is not currently implemented. Before any first-Owner or self-service path, approve how identity/email is verified, whether stronger proof is required, how verification is revoked, and who can attest it. Do not treat domain ownership alone as proof of individual authority.
- **Duplicate handling:** Options include block-on-exact-match, allow-with-review, or permit separate organizations. Proposed default: detect likely duplicates using owner-reviewed business identity evidence and require manual review; never automatically merge, transfer records, or grant access based on a name/address match. Exact identity fields and evidence are undecided.
- **Security/data integrity:** Creation plus first membership/Owner designation must ultimately be atomic and auditable. Any duplicate-review process must not expose another organization's private profile. Recovery must be independent from the operator whose authority is being restored.
- **Dependencies:** TDR-05 location provisioning; TDR-06 membership and transfer; TDR-08 data mapping; TDR-10 prototype/production operations.
- **Explicit approval required:** Authority for creation, first-Owner selection, identity verification standard, duplicate definition/reviewer, recovery authority, and audit requirements are unresolved. No owner/approver is established.

### TDR-05 — Organization/location model and location access

- **Status:** One organization per location and no shared warehouses initially are proposed review directions. Branch/warehouse hierarchy and location-grant policy remain unresolved.
- **Options:** Organization-wide operations without locations; one organization root with its own branch/warehouse locations; or parent/child, shared warehouse, and per-member location-grant structures.
- **Proposed default:** Each location belongs to exactly one organization; no shared warehouse initially. Keep location hierarchy and explicit member-to-location grants out of the initial scope unless required. Proposed access split: organization-level access for organization catalog/settings; location-scoped access for inventory, sales, receiving, returns, and stock movements. Whether an authorized organization member may access every location or only assigned locations must be approved before routes are enabled.
- **Trade-offs:** Organization-wide access is simpler and reduces administrative overhead but may be too broad for chains. Location grants reduce exposure but add membership lifecycle, inheritance, invitation, reporting, and revocation complexity.
- **Security/data integrity:** A location selector is not authority. Validate active membership, operation capability, and location-to-organization consistency server-side. Product, location, and transaction relationships must share the same organization. No historical location is inferred.
- **Dependencies:** TDR-06 role/capability matrix; TDR-08 transactions; TDR-07 historical attribution; TDR-09 AI aggregation.
- **Explicit approval required:** Retail operations/security authority is unresolved. Approve organization-wide versus restricted access, grant lifecycle and future-location inheritance, branch/warehouse hierarchy, and whether a shared warehouse may ever be supported.

### TDR-06 — Membership lifecycle, role capabilities, and sensitive actions

- **Status:** Membership role labels and core membership safeguards are recorded as confirmed policy in the existing design. Business-operation permissions are unresolved. This register's capability matrix is a proposal only.
- **Options:** Fixed role bundles; explicit capabilities evaluated separately from membership roles; or per-organization custom permissions.
- **Proposed default:** Use explicit capabilities evaluated against active membership, organization, and applicable location. Deny any capability not expressly approved. Preserve Owner/Manager/Staff as membership roles and preserve global `user`/`staff`/`admin` without mapping. Do not add a Viewer role under the existing direction.

**Permission decision template (all business capabilities below are unresolved and denied until approved):**

| Resource | Action | Role/capability | Organization/location scope | Sensitive fields | Audit requirements | Revocation behavior | Approval status |
|---|---|---|---|---|---|---|---|
| Operational records | Read/list/search/create/update | Owner / Manager / Staff assignment TBD | Organization-wide or named location(s), TBD | Fields/data classes TBD | Events and retention TBD | Recheck membership/capability; in-flight semantics TBD | Unresolved; deny |
| Reports and exports | View/generate/download | Owner / Manager / Staff assignment TBD | Organization/location and aggregation scope TBD | Included fields and minimization TBD | Creation, access, and download events TBD | Recheck at generation and retrieval; expiry/session behavior TBD | Unresolved; deny |
| Consequential records | Delete/void/refund/reverse/adjust | Separate capability and role assignment TBD | Organization/location and source relationship TBD | Financial, inventory, and personal data TBD | Actor, target, reason, outcome, and integrity TBD | Recheck before commit; concurrent/revocation behavior TBD | Unresolved; deny |
| Membership administration | Invite/change role/remove/transfer | Existing membership-policy rules apply only to actions explicitly covered there; other assignments TBD | Organization; location scope not applicable unless approved | Account and membership data TBD | Membership changes must be auditable; detailed controls TBD | Revalidate authority for the specific action; in-flight behavior TBD | Mixed: some membership policy is recorded; implementation/details remain open |
| Platform support | Cross-tenant support/read/action | Separate platform capability; tenant roles do not grant it | Platform/system and audited tenant context TBD | Data access minimized; exact fields TBD | Platform audit policy TBD | Independent revocation and session behavior TBD | Unresolved; deny |

Do not treat candidate entries as grants. The template must be completed and approved per resource/action before implementation; blank or unresolved cells mean deny. Existing Owner/Manager invitation and Owner role-change/removal policies remain separately documented in [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md); this table does not extend or replace them.

- **Lifecycle proposal:** Continue the existing invitation baseline only when implementation prerequisites are met: organization-bound, role-bound, single-use, expiring invitations; verified matching recipient email; authenticated acceptance; auditable membership changes. Ownership transfer should require explicit verified acceptance by the incoming Owner, an authorized outgoing Owner or separately approved recovery path, a reason/audit record, and protection against leaving no eligible Owner. These are proposed details where not stated by existing policy.
- **Revocation/stale sessions:** Check account activity, organization state, active membership, permissions, and required location scope server-side for each protected operation. Do not rely on JWT role claims. Define consistency for in-flight transactions and long-running requests; on revocation, subsequent authorization must fail. Exact session invalidation and reauthentication freshness mechanisms remain undecided.
- **Sensitive controls:** Require separate explicit capabilities for sensitive reports, exports, destructive deletion, voiding, refunds, and reversals. Candidate safeguard: preserve financial/stock history and record compensating reversals rather than editing/deleting completed transactions. Reason, audit, reauthentication, and approval requirements remain policy questions.
- **Security/data integrity:** Protect least privilege, preserve audit history, prevent stale authority, and validate authorization at repository/service boundaries. A frontend hide/show control is not enforcement.
- **Dependencies:** TDR-04 governance; TDR-05 location access; TDR-08 transaction reversals; TDR-09 output access; TDR-10 audit/recovery and release controls.
- **Explicit approval required:** Product/security authority is unresolved. Approve capability-to-role mapping per endpoint, field-level visibility, sensitive-action controls, session/revocation behavior, and transfer/recovery rules. Do not implement this candidate matrix as approved policy.

### TDR-07 — Historical ownership, evidence, and data disposition

- **Status:** No inferred ownership is an existing direction. Evidence standards, mapping approver, and retention/exclusion rules are unresolved.
- **Options:** Infer from current account/role or record contents; use owner-provided authoritative evidence; leave ambiguous rows unassigned; or explicitly exclude/retain records under an approved policy.
- **Proposed default:** Require documented, independently reviewable evidence for every organization/location mapping. Candidate evidence may include owner-approved business records or system-of-record references; no evidence category is accepted until the data owner approves it. Current global account roles, record presence, names, email domains, and guessed business relationships are insufficient on their own.
- **Mapping authority:** Require approval by an identified data owner or delegate independent of the person proposing the mapping. The approval authority and separation-of-duties rule are not established. Keep a protected mapping record with evidence reference, proposed mapping, approver, validation outcome, and timestamp only after this design is approved; this is a design suggestion, not an existing mechanism.
- **Separate validation gates:** Ownership evidence and approval establish only the proposed organization/location mapping. Independently validate transaction/domain integrity, including required same-tenant relationships, source-document links, state invariants, and any approved financial or inventory checks. Independently determine resource eligibility for tenant-facing access and derived analysis. A verified organization mapping alone must not make incomplete, conflicting, orphaned, or otherwise ineligible history available to routes or AI.
- **Conflicts/orphans/unmapped rows:** Preserve source rows. Conflicting or orphaned records remain inaccessible to tenant-facing routes and derived analysis pending adjudication. Do not merge duplicates, delete, fabricate a parent, or assign a fallback tenant. Define explicit disposition for records that cannot be mapped or validated: continued restricted retention, approved exclusion/deletion, or another lawful/owner-approved treatment. Until those rules are approved, unresolved records stay inaccessible and are not silently purged.
- **Retention:** No duration is recommended without owner, legal, and operational requirements. The retention schedule, archive access, and eventual deletion authority require explicit approval; until then do not silently purge unresolved data.
- **Security/data integrity:** Only verified, internally consistent mappings may become tenant-visible. Validate counts, relationships, and business totals on protected data; publish only approved privacy-safe aggregate evidence. Do not log or expose source private data unnecessarily.
- **Dependencies:** TDR-01/02 product identity; TDR-03 supplier ownership; TDR-05 location model; TDR-08 transaction relationships; TDR-10 backup/recovery.
- **Explicit approval required:** Data owner and authority are unresolved. Approve accepted evidence, mapping review authority, separate integrity and eligibility checks, conflict handling, retention/archive, and exclusion/deletion criteria.

### TDR-08 — Sales, purchase orders, receiving, returns, refunds, and stock movements

- **Status:** Preserve history and enforce same-tenant relationships for new operational records are proposed review directions. Current data is product-linked and globally scoped; historical ownership/relationships are not established.
- **Options:** Add tenant ownership to existing product-linked records; introduce organization-scoped transaction headers/lines; or redesign transaction models before tenant rollout.
- **Proposed default:** Preserve existing historical records without fabricating missing attributes. For new operational records, require an organization and validate all related products, suppliers, locations, source transactions, and orders belong to the same organization. Decide header/line models before enforcing financial or movement invariants; do not mandate a broad rewrite without product approval.
- **Domain questions requiring decisions:**
  - **Sales:** receipt/header and line model; product/price snapshot; actor, location, currency/tax, and correction policy.
  - **Purchase orders:** supplier relationship, destination location, line structure, approval states, partial receipts, cancellation, and idempotent receiving.
  - **Returns/refunds:** whether source sale/line is mandatory, cross-location processing, quantity/refund limits, payment handling, and reversal/audit behavior.
  - **Stock movements:** adjustment versus transfer, source/destination locations, reservations, in-transit states, idempotency, and source-document links.
- **Transaction integrity proposal:** Validate authorization and related-resource scope within the same transaction as consequential writes where feasible. Inventory effects, source-document state, stock events, and sale/receipt/return records must commit or roll back consistently. Define duplicate-request/idempotency and concurrent-update handling before enabling writes.
- **Security/data integrity:** A valid foreign key alone does not prove same-tenant scope. Use application validation and tenant-aware relational constraints where supported. Completed history should not be destructively edited; candidate policy is append-only correction/reversal, pending approval.
- **Dependencies:** TDR-01/02 product identity; TDR-03 suppliers; TDR-05 locations; TDR-06 permissions/sensitive actions; TDR-07 historical mapping; TDR-09 analytics.
- **Explicit approval required:** Retail/accounting authority is unresolved. Approve the transaction model, financial/stock invariants, refunds and reversals, receiving states, attribution, idempotency, and treatment of unmapped historical relationships.

### TDR-09 — AI, forecasting, and analytics scope and data use

- **Status:** Tenant-scoped inputs and outputs, no cross-tenant training/reuse without separate approval are proposed review directions. AI business routes are currently guarded.
- **Options:** Organization-level analysis; location-level analysis; both with explicit aggregation; cross-tenant aggregate/training with separate consent and safeguards; or no AI/analytics until isolation is established.
- **Proposed default:** Keep current business AI unavailable. Future analyses must use only authorized tenant-scoped inputs and return outputs only to the same authorized scope. Support organization or location aggregation only as an explicit request scope whose access is verified. Do not combine tenant data or train/reuse it across tenants without separate, informed approval.
- **Historical eligibility:** Exclude unmapped, disputed, incomplete, or integrity-failing history from tenant analysis. Define a validated date window, completeness requirements, and treatment of missing location/product links before considering legacy rows.
- **Provenance and lifecycle:** Future persisted results should record sufficient scope and provenance to authorize retrieval and assess staleness (for example, tenant/location aggregation and source window); exact fields are not schema decisions here. Caches, jobs, artifacts, and downloads must be tenant-bound at creation and retrieval, with retention/deletion rules. Do not assume any such persistence currently exists.
- **Security/data integrity:** Authorize before source reads and before transmitting data to an AI service; do not rely on product IDs alone. Treat derived outputs as sensitive. Validate request and result scope. Avoid cross-tenant cache-key collision and prevent unauthorized job/result enumeration.
- **Dependencies:** TDR-01/02 product identity; TDR-05 location model; TDR-06 permissions; TDR-07 mapping; TDR-08 source transactions; TDR-10 infrastructure and release.
- **Explicit approval required:** Product/security/data authority unresolved. Approve aggregation levels, eligible history, provenance, model training/reuse, retention/deletion, and cache/job/artifact security requirements.

### TDR-10 — Isolation boundary, backup, recovery, and release acceptance

- **Status:** Shared SQLite with application-enforced isolation is recorded for the college prototype/demo only. Production architecture and operational readiness are unresolved.
- **Options:** Shared SQLite with scoped application access and tenant-aware constraints; separate databases; or another database/service boundary with additional isolation controls.
- **Proposed default:** Retain shared SQLite only within the approved prototype/demo boundary. Do not represent it as production-safe or infer production deployment controls. Select production isolation only after workload, deployment topology, availability, recovery objectives, tenant isolation expectations, budget, and operational capability are evaluated.
- **Backup/recovery prerequisites:** Before any persistent migration, identify the authorized target, take a SQLite-consistent backup accounting for WAL/journal state, verify restore on an isolated copy, document write-freeze/cutover and post-cutover recovery limits, and define recovery objectives and decision authority. No numerical RPO/RTO or retention period is assumed.
- **Rehearsal/release:** Rehearse forward migration and recovery on disposable synthetic data covering duplicates, orphans, unmapped rows, constraint failures, and interrupted steps. Use privacy-safe pre/post aggregates and integrity/foreign-key checks. Keep schema migration, data reconciliation, authorization, onboarding, and route enablement as separate gates.
- **Security/data integrity:** Authentication plus application filtering is not database row-level security. SQLite constraints do not replace authorization. Production review must assess defense in depth, operator access, monitoring, backups, key/secrets management, and deployment controls using actual evidence.
- **Dependencies:** All decisions TDR-01 through TDR-09, especially TDR-04 provisioning and TDR-07 mapping.
- **Explicit approval required:** Infrastructure/security and data owners are unresolved. Approve prototype boundary, production architecture, backup/restore controls, recovery objectives, migration authority, rehearsal evidence, and release gate owners.

## Dependency-aware future migration sequence

This sequence is proposed and is not authorization to migrate, provision, or enable routes.

1. **Approve blockers:** Record an authorized approver for every TDR, resolve organization/first-Owner authority, identity verification, location-access policy, operational permissions, data mapping authority, and production boundary.
2. **Freeze model decisions:** Finalize catalog/SKU/barcode identity, supplier relationships, locations, transaction semantics, audit/recovery, and AI data use. Update the scope matrix, authorization matrix, and migration plan so they agree with approved decisions.
3. **Establish migration evidence:** Identify target and source of truth without exposing secrets/data; approve backup, restore, maintenance, validation, and recovery process. Rehearse only on disposable synthetic copies until separately authorized.
4. **Design additive schema and migration contract:** Preserve existing rows and global roles; define representation for unmapped records. Do not assign arbitrary organization/location IDs. Specify tenant-safe references and approved uniqueness constraints.
5. **Map and reconcile in dependency order:** Verified organization mapping; operational products and supplier relationships; locations; inventory and stock movements; sales and purchase orders; returns; then forecasts/replenishments. Adapt order to final model. Unmapped or conflicting records stay inaccessible.
6. **Implement scoped enforcement under the guards:** Authenticate and resolve current membership/capability/location; scope all list/search/read/write/delete paths in repositories; validate cross-resource references transactionally; preserve the 503 containment until complete.
7. **Validate transaction and authorization behavior:** Run synthetic multi-tenant route-to-repository tests for cross-tenant IDs, relationship substitution, concurrency, retries, revocation, sensitive operations, rollback, and unmapped rows. Verify migrations, constraints, backup restore, and accounting/inventory invariants.
8. **Integrate AI and clients:** Only after source authorization, add tenant/location request context, scoped analytics/results, frontend selection, and retrieval checks. Validate AI payload/output boundaries and any persistence. No client selector serves as authority.
9. **Release by independent gates:** Obtain separate review for schema, ownership reconciliation, authorization, AI/data use, operations, and onboarding. Remove API/AI 503 guards only after explicit release approval, verified tests, monitoring/recovery readiness, and no unscoped path. Enabling onboarding is a separate approval and release.

## Decisions blocking implementation

At minimum, the following must be explicitly resolved before relevant work can proceed:

1. Who may create an organization and appoint/replace the first Owner; identity verification and recovery authority.
2. Whether a shared product reference catalog is needed; barcode type, packaging, and archived-identifier reuse rules.
3. Supplier sharing decision and historical supplier ownership.
4. Location-wide versus location-restricted permissions, hierarchy, and future-location inheritance.
5. Endpoint/field capability matrix for Owner, Manager, and Staff, including sensitive reports/exports and deletion/void/refund/reversal.
6. Historical evidence standard, mapping approval authority, unresolved-record retention/exclusion, and privacy controls.
7. Sales/order/return/refund/receiving/stock-movement relationships and financial/inventory invariants.
8. AI aggregation, eligible history, data reuse/training, provenance, cache/job/artifact retention and retrieval.
9. Production isolation architecture, backup/restore/recovery objectives, and independent release approvers.

The initial prototype can continue to keep business access unavailable while these remain open; no default organization, permission, or historical mapping is implied.

## Future implementation acceptance criteria

Implementation is not accepted unless all applicable criteria are reviewed and demonstrated:

- Approved decisions are recorded with named authority and scope; no proposal is silently treated as policy.
- No historical record is assigned by inference; every exposed legacy row has approved mapping evidence, and unmapped/conflicting rows are inaccessible.
- For each exposed historical record, authorization for the actor/action, resource eligibility for that use, and domain-integrity validation are independently satisfied. A verified organization mapping alone is insufficient; incomplete or inconsistent history is excluded from tenant routes and AI until an approved disposition.
- Organization and location scope is validated server-side; direct ID, list, search, update, delete, export, and derived-result retrieval paths are tested for cross-tenant and cross-location isolation.
- Every related resource is checked for same-tenant consistency; authorization-sensitive multi-row operations are atomic or have an explicitly approved recovery design.
- The permission template is completed and approved per resource/action across role/capability, organization/location scope, sensitive fields, audit, revocation, and approval status; unresolved capabilities remain denied.
- SKU/barcode normalization, case/whitespace, archived reuse, supported barcode types, packaging/multiple-code representation, and conflict behavior follow explicitly approved rules; no semantics are inferred.
- SKU/barcode uniqueness, product/reference separation, supplier scope, and transaction invariants are enforced consistently by application logic and supported database constraints.
- Membership revocation, disabled accounts, stale sessions, role changes, and location grants fail closed on subsequent protected operations; in-flight behavior is explicitly tested.
- Sensitive reports, exports, deletions, voids, refunds, and reversals have approved capabilities, audit coverage, and non-destructive history treatment.
- AI receives only inputs that pass actor authorization, resource-eligibility review, and data-integrity validation within the authorized scope; outputs and any caches/jobs/artifacts are scoped at creation and retrieval; no unapproved cross-tenant reuse occurs.
- API and AI 503 guards remain enabled until an explicit, independently reviewed release gate verifies full route coverage, tests, migration state, backup recovery, monitoring, and rollback limitations.
- Database migration is rehearsed on disposable synthetic data, restore is verified, integrity and tenant relationship checks pass, and no live migration is triggered by successful tests.
- No organization onboarding or first-Owner workflow is enabled without its separate approved identity, authority, duplicate handling, audit, and recovery design.

## Approval record

No approvals are recorded here. For each TDR, record the approving authority, decision, date, scope, and supporting evidence only after the project owner establishes who is authorized to approve it. Do not invent approvers or approval dates.
