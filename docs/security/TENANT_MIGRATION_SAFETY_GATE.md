# Tenant Migration Safety Gate

**Status:** Proposed migration/runbook gate; not an executable migration or authorization to run one.  
**Current state:** Business tables are globally scoped. Existing database contents and applied migration state were not inspected.

## Non-negotiable safety rules

1. Do not infer organization or location ownership from global presence, global user roles, one current product relation, or a default tenant.
2. Preserve existing records and files. Never delete, merge, rewrite, or expose ambiguous rows without an approved, reviewable decision.
3. Do not enable tenant business access while ownership, relationship consistency, and request authorization are incomplete.
4. Keep schema DDL, ownership reconciliation, authorization rollout, and onboarding enablement as separate gates.
5. Treat database path resolution and migration state as safety-critical. The source documents path differences for runtime, Drizzle CLI, and migration CLI; resolve and verify the exact target under every supported invocation before any mutation.
6. Use a consistent backup that accounts for SQLite WAL/journal state and prove restoreability before migration.

## Phase 0 — Approvals and inventory (no database mutation)

- Approve D1 organization creation and first-Owner authority, D11 ownership mapping, product/supplier sharing (D8/D9), location permissions/hierarchy (D5/D6), AI data use (D12), and relevant D13 audit/recovery controls.
- Define the authoritative evidence source, mapping reviewers, dispute/ambiguity process, and mapping provenance fields.
- Inventory database file identities and deployment ownership without reading business rows. Establish a single deterministic path policy for API runtime, root/workspace CLI, Drizzle Kit, migration scripts, tests, and seed guard.
- Document exact current and target schema versions, SQLite version, foreign-key settings, WAL/journal mode, connection behavior, and write topology using approved non-sensitive diagnostics.
- Freeze the release boundary and identify all route/service processes that could read or write during cutover.

**Stop if:** ownership approvers or authoritative evidence are unspecified; the intended DB path is ambiguous; migration state cannot be established without opening an unapproved database; or D1 remains unresolved before tenant onboarding.

## Phase 1 — Mapping design and privacy-safe baseline

- Produce a mapping specification for each entity in [LEGACY_DATA_OWNERSHIP_ASSESSMENT.md](./LEGACY_DATA_OWNERSHIP_ASSESSMENT.md). Record source ID, proposed organization and location where applicable, evidence reference, reviewer, decision status, and timestamp.
- Keep actual evidence and any personal/business content in an approved protected system. Do not include it in logs, source control, general-purpose reports, or test fixtures.
- Define classifications: verified, pending review, ambiguous/conflicting, orphaned, excluded by approved decision, and not applicable. Unresolved rows remain inaccessible.
- Define measurable baseline and post-migration checks: per-table counts, required field null counts, relationship validity, uniqueness, scoped totals, inventory quantities, business invariants, and derived-output provenance. Do not invent tolerances after observing results.
- Capture metadata-only database identity and backup references separately from contents. Do not inspect production rows as part of routine path verification.

**Stop if:** there is no record-level trace from mapping decisions to evidence; expected validation metrics/tolerances are not agreed; or any proposed default assignment remains.

## Phase 2 — Schema and constraint design

- Design additive tenant ownership columns/tables and indexes for all tenant-owned entities, with explicit decisions for shared product/supplier entities.
- Decide whether tenant ownership belongs directly on rows, is enforced by tenant-aware composite keys, or uses an explicitly designed relationship. Keep the organization boundary explicit at repository/service boundaries.
- Design tenant-safe foreign keys/constraints so a purchase order cannot refer across organizations to supplier/product, and stock/sales/return/replenishment relations cannot cross organization or location scope.
- Define location balance identity; current inventory is unique per product and has no location. Do not translate that invariant blindly to a multi-location model.
- Decide whether a sale header/line and purchase-order header/line split is required; no sale-items or purchase-order-items table exists today.
- Define how forecasts/replenishments record aggregation level and source provenance. Decide how old derived records lacking source scope are handled.
- Keep organization creation unavailable and do not define an ownerless pending state unless D1 explicitly approves that lifecycle and schema.

**Stop if:** the schema allows same-tenant predicates to be bypassed by related IDs, the model cannot represent approved location ownership, or migration design requires silently changing global role semantics.

## Phase 3 — Disposable rehearsal and backup/restore

- Create a fully isolated disposable SQLite database from the approved schema baseline using synthetic fixtures only. Do not point rehearsal at any existing user database.
- Exercise the migration against representative cases: mapped, pending, ambiguous, orphaned, duplicate keys, conflicting product/supplier ownership, absent locations, removed membership history, and failed audit/write scenarios.
- Verify foreign-key enforcement on the migration connection itself and run schema/FK consistency checks. Check the intended Drizzle migration sequence and journal without treating journal presence as proof of database application state.
- Take a consistent backup with SQLite-aware handling of WAL/journal files. Restore it to an isolated location and verify schema and privacy-safe aggregates before approving migration.
- Rehearse rollback, restore, process restart, and recovery after partial migration against disposable copies. Determine the exact point at which new writes make simple rollback unsafe.
- Prove repeated migration/reconciliation execution is safe: migrations follow the supported versioning mechanism; mapping application is idempotent and does not duplicate ownership, memberships, or audit events.

**Stop if:** restore verification fails, rehearsal changes unrelated records, duplicate/idempotency handling is unknown, a foreign-key violation remains, or a rollback path would lose acknowledged writes.

## Phase 4 — Production preflight and go/no-go

Before any approved production migration:

- Obtain explicit change authorization and maintenance/write-freeze plan.
- Confirm the exact canonical database path and identity in the actual execution environment without printing secrets or reading business contents. Prevent silent creation of an empty database at an unintended path.
- Confirm exclusive/controlled writers, backup identity and successful restore, disk capacity, SQLite version, migration state, path parity, FK enforcement, and rollback owner/runbook.
- Snapshot privacy-safe validation metrics under the approved procedure.
- Freeze a reviewed migration artifact and checksum; ensure only approved code/schema changes are included.
- Verify all routes remain disabled or fail-closed until every required ownership mapping and tenant authorization check has passed.

**Go only if every prerequisite is signed off and the target database identity is unambiguous.** An incomplete approval, missing backup, ambiguous mapping, unexpected schema/migration state, active uncontrolled writer, failed validation, or tenant-visible unassigned row is an automatic **no-go**.

## Phase 5 — Migration and ownership reconciliation

1. Stop or gate writes according to the approved plan; verify no background/API process can mutate the target.
2. Confirm the canonical database path again immediately before opening it.
3. Apply only the reviewed additive schema migration using the approved deterministic command. Do not combine schema application with data ownership assignment.
4. Validate new tables/indexes/constraints, foreign keys, and expected schema version before reconciliation.
5. Apply only reviewed mapping records using an idempotent, transactionally bounded reconciliation process. Preserve source IDs and existing business values. Store mapping provenance and outcome under the approved access policy.
6. Keep ambiguous/orphan/conflicting rows unmapped and inaccessible. Do not force them into a catch-all tenant or exclude/delete them without explicit approval.
7. Validate same-organization links and required location relationships across all rows. Use only approved privacy-safe aggregates in the migration report.
8. Do not enable routes or expose partial results during the intermediate state.

Use transactions where SQLite and the operation permit. For rebuilds or multi-step changes that cannot be safely atomic, define durable checkpoints and recovery procedures in advance. Do not assume code rollback reverses committed data writes.

## Phase 6 — Verification and cutover

Required post-migration evidence:

- Expected schema/migration version, indexes, constraints, and FK enforcement are present.
- `foreign_key_check` reports no unapproved violations.
- Source and destination row counts reconcile; financial totals, inventory balances, and other agreed invariants meet pre-approved tolerances.
- Every tenant-exposed business row has a verified organization mapping, and location-scoped rows have a valid approved location where required.
- No relationship crosses organizations; duplicate/natural-key decisions match approved policy.
- Mapping ledger and audit event counts reconcile with the approved operation; failures rolled back atomically.
- Backup restore and rollback/recovery remain usable; migration logs contain no secrets or business payloads.
- Two-tenant integration suite passes across collection, direct-ID, nested-ID, writes, transaction side effects, AI inputs/outputs, and membership revocation.
- No route enables tenant access until mapping and authorization validation gates pass.

If any condition fails, keep tenant access disabled, stop writes, preserve the failed state and evidence under access control, and follow the pre-approved recovery plan. Do not improvise a backfill or rollback on production.

## Phase 7 — Controlled application rollout

- Deploy tenant-aware repositories/services and request authorization behind an explicit feature gate.
- Keep unassigned/ambiguous records inaccessible; do not use an organization fallback.
- Introduce onboarding only after D1 authority and first-Owner provisioning are approved and tested. Organization creation does not itself authorize legacy record assignment.
- Monitor scoped denial counts, unmapped-record access attempts, FK violations, and consistency metrics without logging tokens or private payloads.
- Expand access gradually only after the relevant product/data owner signs off on mapping accuracy and operational recovery.

## Rollback and recovery

- Before tenant-scoped writes begin, schema rollback may be possible only if the tested rollback procedure proves it safe for the actual migration.
- After tenant-scoped writes begin, do not assume application rollback is data rollback. Prefer a tested forward fix or a restore plan that accounts for all writes since backup.
- Keep immutable protected copies of migration artifacts, mapping decisions, backup identity, validation outcomes, and operator approvals according to approved retention policy.
- Never remove or overwrite the only recovery copy. No deletion, database reset, or unreviewed repair is authorized by this document.

## Go/no-go checklist

### Go requires all of the following

- [ ] D1 creator/first-Owner authority, identity verification, duplicate handling, and recovery approved.
- [ ] D11 record-level evidence and ownership mappings approved; ambiguous records quarantined.
- [ ] Product, supplier, location, transaction, and derived-data ownership decisions approved.
- [ ] Tenant-safe schema and repository/service design reviewed.
- [ ] Deterministic DB target/path and applied migration state verified.
- [ ] Consistent backup restored and validated in isolation.
- [ ] Disposable rehearsal, idempotency, concurrency, rollback, and synthetic cross-tenant tests pass.
- [ ] Production validation metrics/tolerances, write freeze, operators, and recovery owner approved.
- [ ] All tenant routes are gated until mapping and authorization checks pass.

### Immediate no-go conditions

- Any proposed catch-all organization/default owner or role-derived ownership.
- Unresolved or conflicting ownership made tenant-visible.
- Unverified DB target or inconsistent runtime/CLI/migration paths.
- Missing or unverified backup/restore.
- Uncontrolled concurrent writes.
- FK, same-tenant relation, count, balance, financial, audit, or integration test failure.
- Any path that permits authenticated-but-unmapped users or records to access business resources.

## Related decision package

- [Legacy Data Ownership Assessment](./LEGACY_DATA_OWNERSHIP_ASSESSMENT.md)
- [Organization Onboarding Decisions](./ORGANIZATION_ONBOARDING_DECISIONS.md)
- [Tenant Isolation Readiness Audit](./TENANT_ISOLATION_AUDIT.md)
- [Migration Plan](../architecture/MIGRATION_PLAN.md)
- [Tenancy Scope Matrix](../architecture/TENANCY_SCOPE_MATRIX.md)
