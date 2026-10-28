# Tenant isolation: current gap and proposed next steps

## Current state

Inventix currently uses SQLite with application-level authentication. The schema has a global `users` table and global product, inventory, sales, stock-event, supplier, purchase-order, return, forecast, and replenishment tables. It has no organization, tenant, membership, or tenant ownership columns. Existing repositories query these resources globally or by resource ID, and AI requests are assembled from those same unscoped records.

SQLite does not provide native PostgreSQL row-level security. No tenant isolation or RLS is implemented by this document or by the current authorization changes. Until a tenant model is designed and enforced, the application should be treated as a single-organization deployment; authentication and user-role checks do not establish organization boundaries.

## Decisions needed before a tenant migration

1. Define the tenant boundary (for example, a customer organization) and whether one user may belong to several tenants.
2. Choose tenant creation and membership onboarding: controlled operator provisioning, invitations, or another verified workflow. Public signup must not grant administrative membership.
3. Define membership roles and permissions independently from global/system administration.
4. Inventory every tenant-owned resource and identify any intentionally shared catalog or reference data.
5. Decide how existing global records and users map to tenants, including ambiguous or orphaned data. Do not assign existing records implicitly without an approved mapping.
6. Define tenant-scoped uniqueness rules, composite foreign-key strategy, indexes, and SQLite-compatible integrity constraints.
7. Specify active-tenant resolution from verified server-side membership. Never accept a tenant ID from a request body or query as authorization.
8. Plan transactional migrations and rollback/backup procedures before changing persisted databases.

## Proposed implementation sequence

1. Approve the decisions above and document a resource-to-tenant ownership matrix.
2. Add organization and membership models, explicit provisioning/invitation flows, and membership-role authorization.
3. Migrate data only after an approved mapping is available; add tenant ownership, uniqueness, and referential-integrity constraints.
4. Thread verified tenant identity explicitly through service and repository calls; scope reads, writes, deletes, related-record validation, and AI context at the data-access boundary. Avoid process-global mutable tenant state.
5. Add tests for cross-tenant reads, ID substitution, related-record references, bulk/list endpoints, writes, AI payloads, and concurrent operations.
6. Review all endpoints and background/operational paths for unscoped access before calling tenant isolation complete.
7. If the persistence layer later moves to PostgreSQL, separately design and test native RLS as defense in depth. Do not describe application filtering or SQLite constraints as RLS.
