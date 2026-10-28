# ADR: Tenant data ownership and isolation

- **Status:** Proposed for owner review; not approved or implemented.
- **Scope:** Tenant-owned business data, locations, operational permissions, and derived analytics.
- **Context:** The business schema and repositories are currently globally scoped. Organization, membership, and location foundations exist, but business access remains intentionally blocked. No live database contents or migration state were inspected for this ADR.
- **Constraints:** Do not infer historical ownership, silently map global roles to membership roles, or enable business access before tenant authorization and data reconciliation are complete.

This ADR captures the high-level options and proposed defaults. The detailed, stable-ID register—including approval checkpoints, governance, identifier semantics, transaction policy, AI data use, and implementation acceptance criteria—is maintained in [TENANCY_DECISION_REGISTER.md](./TENANCY_DECISION_REGISTER.md). The register is a proposal, not implementation approval or evidence of existing capability.

For any tenant-facing access or derived analysis, keep three gates distinct: **authorization** (may this actor perform this action in the organization/location scope?), **resource eligibility** (may this record be exposed or used for this analysis?), and **data integrity** (are the required relationships and domain invariants valid?). Passing one gate does not imply the others; ownership mapping alone is not sufficient for exposure.

## 1. Product catalog ownership and SKU/barcode uniqueness

**Options**

1. Keep operational products global, with all organizations sharing product attributes.
2. Make products organization-owned and optionally link them to a separate shared reference catalog.
3. Use only a shared catalog, with organization-specific operational data elsewhere.

**Proposed default:** Option 2, consistent with the previously recorded hybrid catalog direction. Operational products, prices, and stock-related attributes belong to one organization. A shared reference is optional, not required, and must contain no tenant-specific operational state. Per-organization SKU uniqueness is proposed; SKU normalization and all barcode uniqueness/identity semantics remain unresolved.

**Security and migration implications:** Every product lookup and mutation must be scoped by verified organization context. Identifier searches and conflicts must not reveal another organization's records. Product references in inventory, sales, stock events, orders, returns, forecasts, and replenishments must resolve within the same organization. Any uniqueness change requires duplicate detection and approved resolution; do not merge records or assume normalization, case, whitespace, archived reuse, barcode types, multiple-code, or packaging semantics.

**Explicit approval required:** Physical schema, shared-catalog need, SKU normalization and archived reuse, barcode types and uniqueness, packaging/multiple-code representation, and conflict behavior require approval. See TDR-01–TDR-02 in the [decision register](./TENANCY_DECISION_REGISTER.md).

## 2. Supplier ownership and sharing

**Options**

1. Keep suppliers globally shared.
2. Make every supplier organization-owned.
3. Separate a shared supplier directory from organization-specific supplier relationships and terms.

**Proposed default:** Option 2: suppliers are organization-owned. Consider a separate shared directory only if cross-organization reuse is an approved product requirement; it must not make private contact details, prices, status, or purchasing history globally visible. No shared supplier directory is assumed to exist.

**Security and migration implications:** Supplier search, read, and mutation must be scoped. Purchase orders must reference a supplier relationship authorized for the same organization. Moving from global rows requires verified ownership mapping; global presence is not evidence that a supplier is shared or belongs to any particular tenant.

**Explicit approval required:** Choose private suppliers versus shared directory, what attributes may be shared, and how historical supplier rows are reconciled.

## 3. Organization and location hierarchy

**Options**

1. Organization-only ownership with no locations.
2. One organization root with organization-owned branch and warehouse locations.
3. A richer hierarchy with parent/child locations, shared warehouses, or location-specific membership grants.

**Proposed default:** Option 2 as the least complex model consistent with the confirmed need for branches and warehouses. Treat each location as belonging to exactly one organization. Do not assume parent-child relationships, cross-organization shared warehouses, or location grants until separately approved.

**Security and migration implications:** Location IDs are selectors, not authorization. For location-scoped operations, verify both organization membership and that the location belongs to that organization; enforce the same-tenant relationship for products and transactions. Do not assign historical inventory or movements to an invented location.

**Explicit approval required:** Whether any entities are organization-wide or location-specific, whether grants restrict a member to selected locations, hierarchy/parent rules, and any shared-warehouse workflow.

## 4. Historical record ownership and reconciliation

**Options**

1. Assign all existing rows to one default organization.
2. Infer ownership from current global user roles, account identity, names, or other circumstantial data.
3. Leave records unmapped until an authorized owner supplies verifiable mappings; keep unresolved rows inaccessible.

**Proposed default:** Option 3. No default tenant or inferred ownership. Preserve source rows; reconcile only from verified evidence. Ownership evidence and approval establish only a proposed mapping: each record must independently pass data-integrity validation and resource-eligibility review before tenant-facing access or derived analysis. A verified organization mapping alone is insufficient. Ambiguous, orphaned, incomplete, or otherwise unresolved rows remain unavailable pending explicit eligibility and disposition decisions.

**Security and migration implications:** This may leave legacy data unavailable after tenant routes are enabled, but avoids cross-tenant disclosure and false ownership. Keep authorization (actor permission), data integrity (valid relationships/invariants), and resource eligibility (allowed for exposure/analysis) as independent gates. Use an additive/expand migration and rehearse it against disposable synthetic data. Do not backfill ownership or location from assumptions, and do not delete, merge, or rewrite legacy data without approval.

**Explicit approval required:** Acceptable evidence, who may approve mappings, integrity checks, resource-eligibility criteria, treatment of ambiguous/orphaned/incomplete records, and any excluded-data retention policy. No data-level mapping or exposure decision can be approved by this ADR.

## 5. Sales, purchase orders, returns, and transaction relationships

**Options**

1. Keep existing product-linked records and add tenant ownership directly.
2. Introduce organization-scoped transaction headers and lines, preserving historical records separately where attribution is incomplete.
3. Redesign the operational transaction model before tenant migration, including receipts, movements, returns, and procurement.

**Proposed default:** Use explicit organization ownership and tenant-consistent references for each record. Design transaction relationships before enforcing constraints: sales and purchase orders should be evaluated as header/line models; returns should reference an approved original sale/line where applicable; stock events should identify their source and location context where the workflow requires it. This is a design direction, not a mandate to rebuild all workflows in one release. Preserve historical rows that lack these links without fabricating them.

**Security and migration implications:** Validate every related product, supplier, location, order, and source transaction against the same organization, including within multi-row transactions. Scope all reads and writes by organization and applicable location. Historical records without source, actor, or location data may not satisfy future invariants and must remain unexposed until treated under an approved reconciliation policy.

**Explicit approval required:** Header/line design, location and actor attribution, purchase-order receiving rules, return/refund linkage and cross-location behavior, stock-movement lifecycle, and handling of historical records that cannot meet new relationships.

## 6. Owner, Manager, and Staff permissions

**Options**

1. Map existing global `user`, `staff`, and `admin` roles to tenant roles.
2. Use organization membership roles with a fixed, role-based permission matrix.
3. Keep membership and operation permissions separate, evaluating explicit capabilities per operation and scope.

**Proposed default:** Option 3, with deny-by-default until the operation matrix is approved. Preserve the already recorded membership roles `Owner`, `Manager`, and `Staff`; do not map global roles to them. Existing recorded safeguards remain: active Owners alone assign/change membership roles, self-promotion is prohibited, and the last eligible active Owner is protected. Membership roles do not by themselves establish unapproved access to business operations. All candidate business capabilities remain unapproved; unresolved capabilities are denied.

**Security and migration implications:** Revalidate active account, membership, permission, and applicable location scope server-side on each protected request; do not trust stale JWT role claims or client-supplied role/tenant values. Existing users and global role values must not be changed or treated as membership grants. Decide each capability by resource, action, role/capability, organization/location scope, sensitive fields, audit requirements, revocation behavior, and approval status. A route remains unavailable where any required permission is unresolved.

**Explicit approval required:** Complete and approve the permission decision template for endpoint-level actions, sensitive reports/exports, deletion/void/refund/reversal, location reach, and revocation behavior. The ADR does not assign business permissions to Owner, Manager, or Staff. See TDR-06 in the [decision register](./TENANCY_DECISION_REGISTER.md).

## 7. Tenant-scoped AI, forecasting, and analytics

**Options**

1. Disable business AI/analytics until tenant isolation is available.
2. Enable analysis only over verified, tenant-scoped source data and scope every result to that same organization/location context.
3. Permit cross-tenant aggregation or model training using customer data.

**Proposed default:** Option 2 as the target architecture, with option 1 as the current operating state. Never combine organizations in an analysis or expose results across tenant boundaries. Do not use tenant data for cross-tenant training or reuse absent a separately approved data-use policy.

**Security and migration implications:** Authorize before source reads and before sending data to the AI service. Scope forecast/replenishment persistence, retrieval, caches, artifacts, and future jobs to the same verified context. Derived output remains sensitive even if source rows are not returned. Unmapped history must not enter tenant-scoped analysis. The API and AI business-access 503 guards remain in place until authorization and output isolation are independently validated.

**Explicit approval required:** Organization versus location aggregation, historical input eligibility, model-training/data reuse, retention, provenance, and any future cache/job/artifact behavior.

## Dependency-aware migration plan

This sequence is a proposal, not an execution authorization. Each gate is independent; passing a schema gate does not enable business access.

1. **Approve this decision set and prerequisites.** Resolve the explicit approvals above, plus organization/first-Owner provisioning and location-grant policy where needed. Confirm the prototype persistence/isolation boundary; current architecture documents approve shared SQLite with application-enforced isolation only for the college prototype/demo, not production.
2. **Finalize data model and invariants.** Define organization and location scope, product/supplier relationship models, transaction relationships, permission checks, uniqueness, and unmapped-row treatment. Identify the required migration order and SQLite constraint/rebuild implications.
3. **Establish migration safety evidence.** Before any live migration, define approved target identification, consistent backup and restore, privacy-safe baseline checks, and recovery procedure. Rehearse forward migration and rollback/recovery on a disposable database with synthetic duplicates, orphans, and unmapped records. No live database work is part of this ADR.
4. **Expand schema without assigning ownership.** After approval, add only the reviewed structures needed to represent ownership and unresolved legacy state. Preserve existing rows; do not create a default tenant, backfill guessed ownership, or expose unassigned rows.
5. **Reconcile in dependency order.** Use verified mappings: organizations first; then operational products and supplier relationships; then locations; then dependent inventory and stock events; then sales, purchase orders, and returns; finally forecasts and replenishments. Adjust this order if the approved relationship model requires it. Keep ambiguous records inaccessible; do not fabricate locations, actors, transactions, or other history.
6. **Implement and test tenant authorization.** Establish server-verified organization and applicable location context, then scope repository reads/writes and validate all related IDs. Cover list/search/ID access, cross-tenant references, mutations, transactions, revocation, and unmapped records with synthetic multi-tenant fixtures. Keep guards active while this is developed.
7. **Integrate derived-data and frontend context.** Only after scoped source access, pass authorized inputs to AI; scope result persistence/retrieval and analytics. Update frontend organization selection and request context to match the approved server contract; client selection is never authority.
8. **Run separate release gates.** Validate schema, reconciled ownership, repository/service authorization, API and AI behavior, and frontend behavior independently. Remove either 503 guard only with explicit review after all relevant coverage and deployment controls are established. Do not enable organization onboarding or first-Owner provisioning as a side effect of this migration.

## Review boundary

No code, schema, routes, permissions, or data were changed by this ADR. The API and AI 503 guards must remain in force. Approval of a proposed default is not implementation approval; all explicit approval items above remain open until the project owner decides them.

Related documents: [organization model](./ORGANIZATION_MODEL.md), [authorization matrix](./AUTHORIZATION_MATRIX.md), [tenancy scope matrix](./TENANCY_SCOPE_MATRIX.md), and [multi-tenant migration plan](./MIGRATION_PLAN.md).
