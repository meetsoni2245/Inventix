# Inventix multi-tenant migration plan

Status: proposal for review only. This is not an executable migration, rollout authorization, or claim that tenant support has been implemented. No database contents were inspected, and this document makes no ownership assignment for existing records.

## Verified current state

- The API uses Express, Drizzle ORM, and SQLite through `better-sqlite3`.
- Business tables remain globally scoped: `products`, `inventory`, `sales`, `stock_events`, `suppliers`, `purchase_orders`, `returns`, `forecasts`, and `replenishments`. Additive schema foundations now include organizations, memberships, locations, organization audit events, and a global account-eligibility flag. No business ownership columns were added.
- The migration journal includes `0000_soft_sabra`, `0001_organization_membership_foundation`, and `0002_account_eligibility` in [`apps/api/drizzle/meta/_journal.json`](../../apps/api/drizzle/meta/_journal.json). This does not prove which migrations have been applied to any database.
- An internal membership service supports scoped membership lookup and transactional Owner-authorized role changes/removal. No routes expose it; no organization creation, first-Owner provisioning, or invitation workflow exists.
- Runtime API DB connection in [`apps/api/src/db/index.ts`](../../apps/api/src/db/index.ts) and the supported migration runner use the shared repository-root database resolver. Runtime enables `PRAGMA foreign_keys = ON`.
- The default database path is repository-root `database/inventix.db`; relative `DATABASE_URL` values resolve from the repository root, and environment loading is anchored to the API workspace and repository root.
- [`apps/api/drizzle.config.ts`](../../apps/api/drizzle.config.ts) anchors schema, migration output, and database paths independently of CWD.
- The migration runner refuses missing/non-regular/symlinked targets, does not create directories or database files, requires exact interactive confirmation for non-default paths, and enables/verifies foreign keys.
- These are source-level facts; migration execution, any database target, and deployment migration state have not been verified.

## Confirmed architecture decisions

- Multi-tenant retail SaaS.
- One user may belong to multiple organizations.
- Flexible branch/warehouse location model.
- Hybrid catalog with organization-owned operational products and optional shared product references.
- Existing Express, Drizzle ORM, SQLite stack.
- D10 approves shared SQLite with application-enforced tenant isolation only for the college prototype/demo; this is not production approval.
- Preserve existing user roles; no silent role mapping.
- Never assume existing records belong to a particular organization.
- Approved D3 membership roles are `Owner`, `Manager`, and `Staff` (no `Viewer`). Only active Owners may assign/change membership roles; prohibit self-promotion and protect the last active Owner. Membership and ownership changes must be auditable.
- Approved D4 direction: preserve global `user`, `staff`, and `admin` without silent mapping. Global `admin` grants no automatic tenant membership or ownership; preserve its existing global semantics subject to authorization review and safeguards against unintended tenant access.
- Organization access requires explicit valid membership and permission checks. Revalidate membership and permissions server-side; do not rely on stale JWT role claims. Validate tenant scope and resource relationships; fail closed for unknown or invalid authorization states.
- The approved D2 lifecycle and invitation baseline is documented in [`MEMBERSHIP_AUTHORIZATION_DESIGN.md`](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). Additive schema groundwork and an internal membership-service milestone exist; neither enables onboarding or tenant isolation for business data.

## Migration principles

1. **Reconcile before assigning:** no tenant ID or location ID may be backfilled from guesswork. Preserve ambiguous, orphaned, or unverified legacy rows unchanged until an owner mapping is approved.
2. **Expand before enforcing:** introduce new structures and compatibility paths before making tenant ownership mandatory. Do not expose partially migrated records through an unscoped route.
3. **Fail closed on tenant access:** once tenant routes are enabled, require verified organization membership and scope all data operations. Do not use a fallback tenant.
4. **Keep roles stable:** preserve global `user`, `staff`, and `admin` values as stored; never silently map them to membership roles. Use the approved Owner/Manager/Staff membership roles and Owner-only role assignment policy. Do not infer tenant membership, ownership, or historical data ownership from any global role.
5. **Protect recoverability:** take and verify backups before each persistent-data migration; document rollback and the point after which writes make rollback unsafe.
6. **Separate code and data validation:** schema migration success alone is not evidence of correct ownership or tenant isolation.
7. **Separate rollout gates:** schema migration, ownership reconciliation, authorization rollout, and tenant onboarding enablement are distinct. Successful DDL must never enable tenant access automatically.

## Proposed migration sequence and gates

### 0. Resolve blockers and freeze a baseline

- Approve the organization/membership/location model, role and permission policy, catalog sharing rules, tenant database strategy, and existing-data reconciliation method.
- Use the source-based [`LEGACY_DATA_OWNERSHIP_ASSESSMENT.md`](../security/LEGACY_DATA_OWNERSHIP_ASSESSMENT.md), proposed [`ORGANIZATION_ONBOARDING_DECISIONS.md`](../security/ORGANIZATION_ONBOARDING_DECISIONS.md), and [`TENANT_MIGRATION_SAFETY_GATE.md`](../security/TENANT_MIGRATION_SAFETY_GATE.md) as decision inputs; none approves a migration or changes unresolved policy.
- Establish one deterministic database-path policy across runtime, CLI, migration scripts, Drizzle Kit, and supported root/workspace invocations. Verify the actual target database, migration state, environment-file loading rules, SQLite version, WAL/journal mode, and foreign-key enforcement without printing secrets or customer data.
- Capture a privacy-safe baseline for the approved target: schema/migration state and aggregate validation metrics. Do not expose or publish private records.
- Inventory which database files are authoritative without reading customer rows. Require explicit target validation before opening a database, and prevent silent creation of a new unintended database.
- Define a deployment freeze or maintenance window policy and recovery point before any persistent-data migration.

**Gate:** no production migration until the intended database target is unambiguous under every supported command invocation.

### 1. Design the tenant-aware data model

- Specify organizations, memberships, locations, optional location grants, operational products, optional shared product references, and tenant-scoped business entities.
- Specify organization/location ownership for each row using [`TENANCY_SCOPE_MATRIX.md`](./TENANCY_SCOPE_MATRIX.md).
- Identify duplicate/conflicting natural keys before changing uniqueness, including SKU/barcode and any tenant-scoped keys.
- Design tenant-safe relations. Evaluate SQLite-compatible composite unique keys/foreign keys and ensure every API write validates related entities in-scope.
- Implement the approved membership-role guardrails (active Owner-only role changes, invitation role limits, Owner-only removals, no self-promotion, and last eligible active Owner protection) without assigning global roles to membership roles. Define remaining onboarding, self-removal, offboarding, and administrator-recovery behavior before relevant rollout.
- Ensure membership/permission checks are revalidated server-side and not sourced from stale JWT role claims; validate tenant scope and related-resource ownership before access or mutation. Unknown or invalid authorization state must fail closed.
- Implement the approved D2 lifecycle and invitation controls incrementally as specified in [`MEMBERSHIP_AUTHORIZATION_DESIGN.md`](./MEMBERSHIP_AUTHORIZATION_DESIGN.md). Do not expose invitation/onboarding routes until token storage/delivery, rate limiting, audit, first-owner provisioning, and open authorization rules are addressed.
- Decide whether a tenant-scoped shared database remains suitable or whether separate DBs/server database are required.

**Gate:** reviewed schema/permission ADR and migration mapping contract; no implicit role or tenant conversion.

### 2. Pre-migration backup and disposable rehearsal

- Use a documented SQLite-consistent backup mechanism. Account for WAL/journal sidecars; a naive copy of only the main DB file may not be a valid backup.
- Record exact approved database path/identity, migration state, relevant file metadata, and backup identity without exposing database contents.
- Restore the backup to an isolated location and verify the restore before proceeding.
- Test the candidate migration against a disposable database with synthetic fixtures, including duplicate keys, orphaned relationships, unmapped ownership, and historical records lacking location/actor attribution.
- Verify disk space, locks, SQLite version, foreign-key enforcement, and recovery steps in that disposable environment.

**Gate:** backup restore and disposable migration rehearsal pass; no real database has been mutated.

### 3. Schema migration (separate gate)

- Apply only the reviewed additive schema and indexes while preserving legacy records. Nullable ownership or a separate reconciliation state may be used only if approved by the design.
- Do not backfill tenant/location ownership in this step. Do not create a default organization or assign rows based on their current global presence.
- Verify expected tables, indexes, constraints, migration version, `PRAGMA foreign_key_check`, and FK enforcement on each relevant connection.

**Gate:** schema and relational checks pass against an approved disposable database with synthetic data. Passing this gate does not enable tenant access.

### 4. Ownership reconciliation (separate gate)

- Create protected, reviewable mapping records from authoritative evidence identified and approved by the data owner.
- Map organization-owned products and supplier relationships before dependent inventory, sales, purchasing, returns, forecasts, and replenishments.
- Require an approved organization mapping for each tenant-owned row and location mapping only where required by the approved model. Do not fabricate historical location, actor, source transaction, or operational context.
- Identify duplicate/conflicting natural keys, orphaned rows, and unresolved dependent relationships. Define explicit treatment for duplicates and orphans before any merge, exclusion, or deletion; none is implied here.
- Keep ambiguous rows quarantined/inaccessible until an approved mapping or explicit exclusion/retention decision is recorded.
- Validate referential integrity, uniqueness, row counts, financial totals, inventory balances, relationships, and scope using privacy-safe aggregate evidence and protected mapping records.

**Gate:** a record is eligible for tenant exposure only after all required organization/location ownership and related-record mappings have been approved and validated. Unresolved rows remain inaccessible.

### 5. Authorization rollout (separate gate)

- Add server-verified membership, permission, and location context; pass it through middleware, controllers, services, and repositories.
- Scope list/search/read/update/delete predicates and validate all related IDs against the authorized organization and relevant location.
- Protect authorization-sensitive multi-record operations transactionally where feasible.
- Keep shared product references separate from organization-owned operational products.
- Authorize AI source reads, generated outputs, and retrieval under the same approved scope. Define scope for any future cache, artifact, export, or job before persistence.
- Deny by default when identity, membership, permission, or scope cannot be established; do not provide an unscoped fallback.

**Gate:** integration tests with synthetic fixtures cover guessed cross-tenant/cross-location IDs, list/search leaks, mutations, related-record substitution, membership revocation/permission changes, concurrent writes, and AI input/output scope. Schema success is not sufficient.

### 6. Tenant onboarding enablement (separate gate)

- Enable organization creation, first-owner assignment, membership invitation/acceptance, and location provisioning only after the relevant policies and operational controls are approved.
- Preserve existing global role values. Any later mapping requires an explicit, reviewed plan; no silent promotion or demotion.
- Ensure onboarding cannot expose unmapped legacy records or grant platform authority.

**Gate:** onboarding, membership revocation/recovery, audit, and platform support controls are reviewed and validated. No migration result enables onboarding automatically.

### 7. Controlled execution and rollout

Before production execution, quiesce writes or use the documented consistent backup, verify the backup restore, confirm the exact target identity and migration state, and ensure no command can silently create a new unintended database.

During execution:

- Use the approved deterministic migration command and target path.
- Use transactions for compatible operations; for SQLite rebuilds or operations that cannot be atomic, use explicit checkpoints and recovery instructions.
- Keep a protected migration log with version, operator, timestamp, target identity, aggregate counts, and validation outcome; never log credentials or customer content.

After execution:

- Compare pre/post row counts, financial totals, inventory balances, relationships, uniqueness, and scope aggregates against the captured baseline and approved mappings. Define transformations/tolerances before execution; do not invent expected values.
- Verify schema version, expected tables/indexes/FKs, `PRAGMA foreign_key_check`, and foreign-key enforcement.
- Verify the tested backup and rollback procedure remain usable; account for writes after cutover before any restore.
- Run scoped API tests and smoke checks against a disposable/approved non-production database before separately enabling authorization and onboarding gates.

### 8. Monitor after independently approved enablement

- Roll out behind a feature/configuration gate only after authorization and data mapping gates pass.
- Initially keep unresolved records inaccessible; do not route them to a default organization.
- Monitor aggregate authorization denials, unmapped-record accesses, FK errors, and migration health without logging tokens or private payloads.
- Define rollback triggers and stop-write behavior. If post-migration writes cannot be safely reversed by code rollback, restore from a verified backup only under an approved recovery procedure and account for writes since backup.
- Reconcile and communicate any data correction with the data owner before widening tenant access.

## Rollback and recovery considerations

- SQLite schema changes may rebuild tables and can be difficult to reverse after tenant-scoped writes begin. Design forward-compatible expand/contract steps and specify a rollback boundary before deployment.
- Code rollback is not sufficient if the new schema or tenant-specific writes are incompatible with the old version.
- Keep the pre-migration backup immutable and protected; verify restore procedures on a copy. Preserve required SQLite WAL/journal consistency.
- Define how to handle writes made after cutover before relying on full database restore; do not silently discard them.
- A record with uncertain ownership must not be assigned to a default tenant during recovery.

## Path and foreign-key risks

- The supported migration entry point is `npm run db:migrate --workspace=@inventix/api`, implemented by [`apps/api/scripts/migrate.ts`](../../apps/api/scripts/migrate.ts). It resolves the database path from the shared repository-root resolver and uses the API workspace migration directory independent of CWD.
- The runner requires an existing regular database file, rejects symlink path components, and requires interactive confirmation of the exact resolved path for non-default targets. The confirmation is an accidental-target safeguard, not operator authentication.
- Direct Drizzle Kit mutation commands are unsupported; they bypass the runner's target confirmation, applied-history checks, and foreign-key/integrity validation. Use Drizzle Kit only for non-mutating inspection/generation workflows unless an equivalent guarded command is explicitly approved.
- The runner validates source journal ordering and SQL-file correspondence, rejects applied history that is not a matching source prefix, and refuses an application schema with missing/empty migration history. This does not establish deployment state and is not a recovery procedure.
- The runner enables and verifies SQLite foreign keys before migration, then runs integrity and foreign-key checks after migration. API initialization also enables foreign keys on its own connection.
- SQLite FK constraints do not enforce tenant ownership by themselves. Tenant-aware related-record constraints and application authorization are both required; neither is PostgreSQL RLS.

## Validation checklist (proposal)

- [ ] Supported root and API-workspace invocations resolve to the same intended database and migrations directory.
- [ ] Relative and absolute `DATABASE_URL` values follow the documented convention; no secret values appear in output.
- [ ] Backup restore is verified before migration.
- [ ] Migration succeeds against a disposable copy; schema and FK checks pass.
- [ ] All exposed legacy records have explicit approved organization/location mappings.
- [ ] Ambiguous and orphaned records remain quarantined and are not assigned implicitly.
- [ ] Tenant-scoped uniqueness and referential integrity checks pass.
- [ ] Cross-tenant and cross-location read/write/delete/related-ID tests pass.
- [ ] AI requests and any persisted artifacts are verified to contain only authorized scope.
- [ ] Rollback procedure is exercised on a disposable copy and limitations after cutover are documented.

## Unresolved decisions and blockers

The unresolved items below use the same names in [ORGANIZATION_MODEL.md](./ORGANIZATION_MODEL.md), [TENANCY_SCOPE_MATRIX.md](./TENANCY_SCOPE_MATRIX.md), and [AUTHORIZATION_MATRIX.md](./AUTHORIZATION_MATRIX.md). No owner, deadline, or approval is implied.

1. **D1 — Organization onboarding and first-owner assignment (unresolved):** decide who may initiate organization creation, who may become the first Owner, and how that authority is established. Existing global roles and account registration do not grant this authority. See [MEMBERSHIP_AUTHORIZATION_DESIGN.md](./MEMBERSHIP_AUTHORIZATION_DESIGN.md#d1-organization-creation-and-first-owner-provisioning).
2. **D2 — Membership lifecycle and recovery (policy decided; implementation details open):** see [`MEMBERSHIP_AUTHORIZATION_DESIGN.md`](./MEMBERSHIP_AUTHORIZATION_DESIGN.md) for approved lifecycle/invitation policy and the implemented internal service. Self-removal is denied provisionally; first-Owner provisioning, invitation implementation, account-disablement workflow, invitation revocation authority beyond automatic revocation, and exceptional recovery remain open.
3. **D3 — Tenant role/permission model (partially decided):** Owner/Manager/Staff membership roles; no Viewer; active Owners alone assign/change roles; no self-promotion; protect last active Owner; audit membership/ownership changes. Active Owners may invite any membership role, Managers may invite Staff only, Staff cannot invite, and only Owners may remove active members. Other operational permission baseline is proposed, not final; sensitive reporting, location permissions, and endpoint-level permissions remain open.
4. **D4 — Legacy role semantics (partially decided):** preserve global `user`, `staff`, and `admin` without mapping them to membership roles; global admin grants no automatic membership/ownership. Preserve global-admin semantics subject to authorization review and safeguards against tenant access. Organization access requires explicit valid membership and permission checks.
5. **D5 — Organization-wide versus location-specific grants**
6. **D6 — Branch/warehouse hierarchy and shared warehouses**
7. **D7 — Inventory transfer, reservation, and in-transit rules**
8. **D8 — Catalog governance and SKU/barcode uniqueness**
9. **D9 — Supplier sharing**
10. **D10 — Persistence isolation strategy (partially decided):** shared SQLite with application-enforced isolation for the college prototype/demo only; not production approval. Production strategy, workload, deployment topology, recovery objectives, isolation commitments, budget, and operational capability remain open.
11. **D11 — Legacy ownership reconciliation**
12. **D12 — AI data use**
13. **D13 — Audit and platform support**

Additional operational parameters remain open: backup tooling/retention, write-freeze policy, recovery objectives, migration invocation/environment contract, and validation tolerances. No runtime path probe or database inspection was performed for this documentation task.
