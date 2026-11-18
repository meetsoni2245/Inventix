# INVENTIX: PHASE 1 CODE REVIEW & INTEGRATION AUDIT

**Project:** `C:\Users\ggmad\Inventix`
**Branch:** `main` (up to date with `origin/main`)
**Audit type:** READ-ONLY technical integration audit
**Date:** 2026-11-18
**Auditor:** Senior Full-Stack Engineer

---

## 1. EXECUTIVE SUMMARY

The Inventix codebase has received a substantial PostgreSQL / Cloud SQL update from Google AI Studio. The update introduces PostgreSQL infrastructure (driver, pool, schema, migrations), Cloud SQL connectivity, organization membership services, purchase-order (PO) services, and PostgreSQL route registration.

**Overall verdict: NOT READY for testing or GitHub synchronization.** The codebase contains multiple **Critical** issues that will prevent the API from starting, will break legacy SQLite-dependent modules at runtime, and will likely prevent connections to Cloud SQL. Migration files have been modified after being applied to the database, creating migration-history inconsistency.

The application can only initialize if a complete set of Cloud SQL environment variables (`SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`) or a PostgreSQL `DATABASE_URL` is provided. No `.env` file exists in the repository, and `.env.example` leaves all Cloud SQL values blank.

### Top risks (in priority order)
| # | Issue | Severity | File |
|---|-------|----------|------|
| 1 | SQLite database is fully mocked/no-op; 28+ legacy modules import it | Critical | `apps/api/src/db/index.ts` |
| 2 | Cloud SQL connection pool uses `ssl: false`; Cloud SQL requires SSL | Critical | `apps/api/src/db/postgres.ts:64` |
| 3 | Migration files modified after being applied to Cloud SQL (file ≠ DB state) | Critical | `apps/api/drizzle/pg/0000_*.sql`, `0001_*.sql` |
| 4 | Migration journal history rewritten (sqlite 8 entries → postgresql 2 entries) | Critical | `apps/api/drizzle/meta/_journal.json` |
| 5 | No `.env` file; app requires Cloud SQL env vars to start | Critical | `.env` (missing), `.env.example` |
| 6 | `schema.sales` referenced in test but removed from schema | High | `apps/api/src/utils/errors.integration.test.ts:469` |
| 7 | Frontend and API both on port 3000; no proxy; CORS mismatch | High | `apps/web/vite.config.ts`, `.env.example` |

---

## 2. REPOSITORY INTEGRITY FINDINGS

### 2.1 Git status (confirmed)

- **Branch:** `main`, up to date with `origin/main`
- **28 modified tracked files**, **14 untracked entries**, no staged changes
- Modified files span: root config, both workspaces (`apps/api`, `apps/web`), docs, migrations, DB config, source code

### 2.2 Changes belonging to the AI Studio update (confirmed)

The following changes are clearly part of the AI Studio PostgreSQL update:

| File | Nature of change |
|------|------------------|
| `apps/api/src/db/driver.ts` | Added `CloudSqlConnectionInput`, `hasCompleteCloudSqlConfig`; `getDatabaseDriver` now throws without complete config |
| `apps/api/src/db/postgres.ts` | Rewritten: Cloud SQL-aware pool, admin pool, advisory locks, health check |
| `apps/api/src/db/schema.pg.ts` | Removed `pgView` import and `sales` view; reformatted tables |
| `apps/api/src/config/env.ts` | `DATABASE_URL` now optional; added `SQL_HOST/DB_NAME/USER/PASSWORD`, `SQL_ADMIN_USER/PASSWORD` |
| `apps/api/src/config/env-loader.ts` | Modified (loading order logic) |
| `apps/api/src/config/database-path.ts` | Unchanged in diff |
| `apps/api/src/config/ai-service-secret.ts` | Line-ending changes (LF→CRLF warning) |
| `apps/api/src/server.ts` | Migration lock now uses `withAdminAdvisoryLock` + admin pool |
| `apps/api/src/app.ts` | Requires PostgreSQL config to throw before app starts |
| `apps/api/src/app-factory.ts` | Health check wrapped in try/catch |
| `apps/api/src/db/index.ts` | **SQLite replaced with mocked/no-op implementation** |
| `apps/api/src/modules/organizations/postgres.ts` | Membership service added; imports from locations |
| `apps/api/src/modules/purchase-orders/schema.ts` | Added postgres-specific Zod schemas |
| `apps/api/src/modules/suppliers/postgres-routes.ts` | Formatting + UUID validation |
| `apps/api/src/routes/postgres.ts` | Purchase-orders route now wired to real router (was `unavailableBusinessRouter`) |
| `apps/api/drizzle.pg.config.ts` | Cloud SQL credentials support; `ssl: false` |
| `apps/api/drizzle/pg/0000_shiny_jack_murdock.sql` | Constraint/index/FK changes (see Migration section) |
| `apps/api/drizzle/pg/0001_sale_idempotency.sql` | Formatting/whitespace changes |
| `apps/api/drizzle/meta/_journal.json` | Dialect rewritten sqlite→postgresql; history truncated |
| `apps/api/drizzle/meta/0001_snapshot.json` | Regenerated to match modified migration state |
| `apps/api/drizzle/pg/meta/0000_snapshot.json` | Regenerated to match modified migration state |
| `apps/api/scripts/migrate-postgres.ts` | Uses `withAdminAdvisoryLock` + admin pool |
| `apps/api/package.json` | Removed `better-sqlite3` dependency |
| `apps/web/package.json` | Dev script: port 3000, host 0.0.0.0 |
| `apps/web/vite.config.ts` | Removed proxy to `:3000`; port changed 5173→3000; `allowedHosts: true` |
| `package.json` | Removed `dev:ai`, `dev:all`, `dev:api:dev` scripts |
| `.env.example` | Added Cloud SQL vars (all empty) |
| `README.md`, `docs/architecture.md`, `docs/database-design.md` | Documentation updates |

### 2.3 Pre-existing local modifications (confirmed)

These changes appear to pre-date or be independent of the AI Studio update:

- `.env` — exists locally but is **not tracked by git** (likely gitignored). Contains runtime secrets. Not modified in this audit.
- `database/*.db` — multiple SQLite backup files (`inventix.db`, backups, pre-migration snapshots). Local SQLite state.
- Root-level files: `audit-current.json`, `audit-report.json`, `review-diff.txt`, `products-diff.txt`, `inventix-files.txt`, `compose.yaml`, `compose.rotation.yaml`, `cleanup_demo_products.py`, `temp_0003_head.sql`, `tatus --short`, `drizzle-kit-0.31.11.tgz`

### 2.4 Duplicate, obsolete, temporary, or suspicious files (confirmed)

| File | Assessment |
|------|------------|
| `apps/api/drizzle/pg/0000_shiny_jack_murdock.sql.pre-reorder-20261117.bak` | **Suspicious/obsolete** — backup of a migration file. Should not be committed. |
| `apps/api/tmp-inspect-sqlite.cjs` | **Temporary** — inspection script. Untracked. |
| `apps/api/src/db/postgres-test.ts` | **Test support** — dynamic-import wrapper for test DB. Untracked (new). |
| `apps/api/scripts/migrate-test-postgres.ts` | **Test support** — test DB migration script. Untracked (new). |
| `apps/api/drizzle-recovery-backup/` | **Suspicious** — untracked directory in `apps/api`. Purpose unknown. |
| `temp_0003_head.sql` (root) | **Temporary/suspicious** — contains SQLite-flavored SQL (backticks, `ALTER TABLE ... ADD`), not PostgreSQL-compatible. |
| `tatus --short` (root) | **Suspicious** — appears to be an accidentally created file (typo of `git status --short`). |
| `drizzle-kit-0.31.11.tgz` (root) | **Suspicious** — downloaded npm tarball at repo root. Not part of source. |
| `database/*.db` + `-shm`/`-wal` files | **Local SQLite state** — backup/runtime databases. Must be preserved (not deleted). |
| `apps/api/src/modules/locations/` | Entire directory untracked (new) — contains `postgres.ts` only. |

**None of these should be deleted or overwritten** per the read-only audit restrictions.

---

## 3. AI STUDIO INTEGRATION FINDINGS

### 3.1 Confirmed problems

**3.1.1 Migration files altered post-application (Critical)**

Both migrations (`0000_shiny_jack_murdock`, `0001_sale_idempotency`) have already been applied to Cloud SQL, yet the working-tree migration SQL files differ from the committed (HEAD) versions. This means the files no longer represent the actual database state. Re-running `drizzle-kit migrate` or `drizzle generate` will produce a different schema than what exists in Cloud SQL.

**3.1.2 Migration journal history destroyed (Critical)**

`apps/api/drizzle/meta/_journal.json` was rewritten:
- **Before (committed):** dialect `sqlite`, 8 migration entries (`0000_soft_sabra` through `0007_add_purchase_order_items_and_po_fields`)
- **After (working tree):** dialect `postgresql`, 2 entries (`0000_shiny_jack_murdock`, `0001_sale_idempotency`)

The complete SQLite migration history (7 migrations) has been deleted from the journal. This is a destructive rewrite of migration history.

**3.1.3 `better-sqlite3` removed from dependencies (Critical)**

`apps/api/package.json` removed `better-sqlite3` from dependencies. Combined with `db/index.ts` being mocked, all legacy SQLite code paths are now non-functional.

**3.1.4 `db/index.ts` SQLite replaced with no-op mock (Critical)**

The entire `db/index.ts` module now returns a mocked database:
- `sqlite` is a no-op object (`prepare` returns no-op statement, `exec`/`pragma`/`close` return `sqlite`)
- `db` is a Proxy that returns empty arrays / nulls for all queries
- Console warning: `[AI Studio] SQLite (better-sqlite3) not connected — using mock`

This was done "for container compatibility" but breaks every module that imports `sqlite` or `db` from `../../db` (see section 8).

### 3.2 Suspected problems

**3.1.5 `drizzle.pg.config.ts` output directory is `cwd`-dependent (Suspected)**

`migrationsOutDir = relative(process.cwd(), resolve(apiRoot, 'drizzle', 'pg'))`. If `drizzle-kit` is run from a directory other than the repo root, the output path will resolve incorrectly, potentially writing migrations outside `apps/api/drizzle/pg`.

---

## 4. POSTGRESQL ARCHITECTURE FINDINGS

### 4.1 Internally consistent elements (confirmed)

| Component | Status |
|-----------|--------|
| `driver.ts` | `getDatabaseDriver(databaseUrl, cloudSql)` returns `'postgres'` only when complete Cloud SQL config exists or `DATABASE_URL` is a postgres URL. Throws otherwise. Consistent with `postgres.ts` and `app.ts`. |
| `postgres.ts` pool construction | Uses `cloudSqlRuntime` (from `SQL_HOST/DB_NAME/USER/PASSWORD`) or `DATABASE_URL`. Pool config has `connectionTimeoutMillis: 15_000`, `idleTimeoutMillis: 30_000`, `max: 10`. Idle error handler attached. |
| `postgres.ts` admin pool | `createAdminPostgresClient()` requires `SQL_ADMIN_USER` + `SQL_ADMIN_PASSWORD` when using Cloud SQL runtime config. Max 2 connections. Tracked in `activeAdminPools` set. |
| `postgres.ts` advisory lock | `withAdminAdvisoryLock(lockId, callback)` creates admin pool, acquires `pg_advisory_lock`, runs callback, releases lock, closes pool. |
| `server.ts` startup | Uses `withAdminAdvisoryLock` for migrations, then `pgPool.query('SELECT 1')`, then `bootstrapAdmin()`. Shutdown calls `closePostgresPool()` (ends app + admin pools). |
| `app.ts` boot guard | Throws if `getDatabaseDriver(DATABASE_URL, cloudSqlConfig) !== 'postgres'`. Prevents app start without PostgreSQL config. |
| `env.ts` validation | Validates: complete-or-none Cloud SQL runtime vars; complete-or-none Cloud SQL admin vars; at least one of (complete Cloud SQL runtime) or (PostgreSQL DATABASE_URL) in non-test. |
| `schema.pg.ts` | All tables use `uuid` primary keys with `gen_random_uuid()`. All tables have `organization_id` for tenant isolation. Foreign keys use composite `(organization_id, id)` where appropriate. Check constraints use `::bigint` casts to avoid integer overflow. |

### 4.2 Inconsistencies (confirmed)

**4.2.1 `ssl: false` hard-coded for Cloud SQL (Critical)**

`apps/api/src/db/postgres.ts:64` — `buildPoolConfig()` sets `ssl: false` when connecting via host/user/password (Cloud SQL runtime config). Google Cloud SQL **requires SSL/TLS** for connections. The `dbCredentials` in `drizzle.pg.config.ts` also sets `ssl: false`.

**4.2.2 `postgres.ts` throws at module load (High)**

`postgres.ts` calls `loadEnvironmentFiles()` at the top level and immediately constructs `pgPool`, throwing if no valid PostgreSQL config exists. Any module that imports `db` or `pgPool` from `./db/postgres` will cause the entire module graph to fail at import time if env vars are absent. This makes testing and conditional loading difficult. The `postgres-test.ts` workaround uses dynamic `import('./postgres.js')` precisely for this reason.

**4.2.3 `sales` pgView removed without replacement (Medium)**

`schema.pg.ts` removed the `pgView('sales', ...)` declaration and the `pgView` import. The comment stated "view SQL not deployed in this phase". While no production code references `schema.sales`, `apps/api/src/utils/errors.integration.test.ts:469` still calls `db.insert(schema.sales)` — a TypeScript error and a runtime failure against the mocked db.

---

## 5. CLOUD SQL CONFIGURATION FINDINGS

### 5.1 Required environment variables (confirmed)

Per `env.ts` validation logic, the app requires **one of**:

- **Cloud SQL runtime:** `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` (all four, or none)
- **Or:** `DATABASE_URL` starting with `postgres://` or `postgresql://`

For migrations/admin operations, additionally:
- `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` (both, or neither)

### 5.2 Runtime database connection configuration (confirmed)

- `postgres.ts` `resolveCloudSqlRuntimeConfig()` reads `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`. Throws if partially set. Returns `undefined` if none set.
- `getDatabaseDriver()` returns `'postgres'` only if `hasCompleteCloudSqlConfig(cloudSqlRuntime)` is true.
- Pool built via `buildPoolConfig()` with `ssl: false`, `max: 10`, timeouts 15s/30s.

### 5.3 Admin database connection configuration (confirmed)

- `createAdminPostgresClient()` uses `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` with the same host/database as runtime config.
- If `cloudSqlRuntime` is undefined but `DATABASE_URL` exists, the admin pool uses `DATABASE_URL`.
- Admin pool is `max: 2`, tracked in `activeAdminPools`, closed via `closeAdminPostgresPools()`.

### 5.4 Connection pooling (confirmed)

- App pool: `max: 10`, `connectionTimeoutMillis: 15000`, `idleTimeoutMillis: 30000`
- Admin pool: `max: 2`, same timeouts
- Both have idle error handlers (`console.error`)
- `closePostgresPool()` ends both app pool and all admin pools

### 5.5 SSL configuration (confirmed — problem)

- **`ssl: false`** is hard-coded for host-based (Cloud SQL) connections in `buildPoolConfig()`.
- Cloud SQL **requires SSL**. Connections will likely fail with "SSL required" or similar PostgreSQL errors.
- No `ssl` options (e.g., `{ ca, rejectUnauthorized }`) are configured for Cloud SQL server certificate validation.

### 5.6 Environment loading order (confirmed)

1. `env-loader.ts` `loadEnvironmentFiles()` loads `API_ENV_PATH` (`apps/api/.env`) first, then `ROOT_ENV_PATH` (repo-root `.env`), without replacing existing `process.env` values.
2. `env.ts` calls `loadEnvironmentFiles()` at module top level, then validates via Zod schema.
3. `postgres.ts` also calls `loadEnvironmentFiles()` at module top level.
4. `drizzle.pg.config.ts` calls both `dotenv.config()` and `loadEnvironmentFiles()`.

Potential conflict: `postgres.ts` and `env.ts` both call `loadEnvironmentFiles()` independently. Since `env-loader` does not overwrite existing values, the first call wins. This is consistent but redundant.

### 5.7 Can the application initialize with current configuration? (confirmed)

**No — not without a `.env` file providing Cloud SQL credentials.**

- No `.env` file is tracked or present in the working tree (it is not in `git status` untracked, so it is either gitignored or absent).
- `.env.example` leaves `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `DATABASE_URL` all blank.
- `app.ts` throws at import time if no PostgreSQL config is available.
- `postgres.ts` throws at module load if no PostgreSQL config is available.

### 5.8 Missing or conflicting configuration (confirmed)

- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` have no defaults and no values in `.env.example`.
- `CORS_ORIGIN` defaults to `http://localhost:5173`, but the frontend dev server now runs on port 3000 (see section 8).
- `ssl: false` conflicts with Cloud SQL's SSL requirement.

---

## 6. MIGRATION INTEGRITY FINDINGS

Both migrations have **already been applied to Cloud SQL**. Per restrictions, no migration files were modified by the auditor and no migrations were executed.

### 6.1 Migration 0000: `shiny_jack_murdock` — committed vs working tree

**Confirmed constraint changes:**

| Element | Committed (HEAD) | Working tree | Assessment |
|---------|-----------------|--------------|------------|
| `po_receipt_unique` | Table-level `CONSTRAINT` on `purchase_order_receipts(purchase_order_id, delivery_number)` | Removed from table; re-added as separate `CREATE UNIQUE INDEX "po_receipt_unique"` | **Constraint→Index conversion**. Functionally similar uniqueness enforcement, but technically a different object type. Since already applied as a constraint in Cloud SQL, the working-tree file does not match the DB. |
| `receipt_quantity_sum` | `CHECK (accepted_quantity + rejected_quantity = total_received_quantity)` | `CHECK (accepted_quantity::bigint + rejected_quantity::bigint = total_received_quantity::bigint)` | **Semantic change** (overflow protection via `::bigint` casts). Already applied without casts in Cloud SQL; file now differs from DB. |
| FK `organization_audit_events_org_membership_fk` | Named `organization_audit_events_target_membership_id_organization_memberships_id_fk` | Renamed to `organization_audit_events_org_membership_fk` | **Foreign-key rename**. Already applied under the old name in Cloud SQL; file now differs from DB. |

**Assessment:** These are **not formatting-only differences**. They are constraint changes, index changes, and a foreign-key rename. Because the migrations are already applied, the working-tree SQL files are now **inconsistent with the actual Cloud SQL database state**.

### 6.2 Migration 0001: `sale_idempotency` — committed vs working tree

**Assessment:** Formatting/whitespace-only differences:
- `gen_random_uuid() ` → `gen_random_uuid ()` (space before paren)
- Table name qualification in CHECK constraint: `trim("idempotency_key")` → `trim("sale_idempotency_keys"."idempotency_key")`
- Foreign key references: `"public"."organizations"("id")` → `"public"."organizations" ("id")` (space)
- Trailing newline added at end of file

No constraint, index, or foreign-key changes. These are cosmetic.

### 6.3 Snapshot files (confirmed)

- `apps/api/drizzle/meta/0001_snapshot.json` — 2324 lines changed. Contains `sale_idempotency_keys` table (dialect: postgresql). Regenerated to match modified migration state.
- `apps/api/drizzle/pg/meta/0000_snapshot.json` — 1265 lines changed. Reflects the **modified** migration state: `po_receipt_unique` as an index (line 1313), `receipt_quantity_sum` with `::bigint` casts (line 1399), `organization_audit_events_org_membership_fk` FK name (line 486).

**Critical inconsistency:** The snapshots reflect the **working-tree migration files**, not the **committed versions that were actually applied to Cloud SQL**. If Cloud SQL was migrated with the committed versions, the snapshots do not match the live database.

### 6.4 Migration journal (confirmed — see 3.1.2)

`_journal.json` dialect changed from `sqlite` to `postgresql`; all 8 historical entries replaced by 2 entries. The journal no longer records the SQLite migration history that preceded the PostgreSQL migration.

---

## 7. SECURITY FINDINGS

### 7.1 Confirmed problems

**7.1.1 Cloud SQL connections without SSL (Critical)**

`apps/api/src/db/postgres.ts:64` — `ssl: false`. Cloud SQL mandates SSL. Disabling SSL exposes credentials and data in transit. Additionally, no server certificate validation (`ca`, `rejectUnauthorized`) is configured, making the connection vulnerable to MITM even if SSL were enabled.

**7.1.2 `.env.example` contains placeholder secrets (Medium)**

`.env.example` includes `JWT_SECRET=change-this-to-a-secure-random-32-character-secret-in-production`, `POSTGRES_PASSWORD=replace-with-a-random-hex-secret`, `AI_SERVICE_JWT_SECRET_FILE=./secrets/ai-service-jwt-secret`. While these are placeholders, committing example secrets to version control is poor practice. The real `.env` (if present) is not tracked — good.

**7.1.3 `JWT_SECRET` optional in non-production (Medium)**

`env.ts` line 29: `JWT_SECRET: z.string().min(32).optional()`. In production, the code does not explicitly require `JWT_SECRET` (unlike `AI_SERVICE_JWT_SECRET` which is required in production at line 118-121). A missing `JWT_SECRET` in production would mean `resolveJwtSecret` may return undefined, potentially weakening authentication.

**7.1.4 `AI_SERVICE_JWT_SECRET` must differ from `JWT_SECRET` (confirmed, enforced)**

`env.ts` lines 122-125 throws if `resolvedAiServiceSecret === resolvedJwtSecret`. Good — prevents secret reuse.

**7.1.5 No secrets displayed (confirmed)**

The audit did not read or expose `.env` or any secret files. `secrets/` directory exists at root but was not inspected.

**7.1.6 Admin credentials for migrations (High)**

`SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` are used by `createAdminPostgresClient()` and `server.ts` for migration execution. These are privileged credentials that, if present in `.env`, would be accessible to any process running the API. The `.env.example` documents them but leaves them blank — correct practice.

### 7.2 Authentication / authorization (confirmed)

- `authentication.ts` `createAuthenticate` verifies JWT `Bearer` token, checks user exists and `isActive === 1`, validates role.
- `auth-postgres.ts` `authenticatePostgres` uses `findById` from `modules/auth/postgres` and `env.JWT_SECRET`.
- `organization-context-postgres.ts` validates `x-organization-id` header, checks `findActiveOrganizationAccess(organizationId, userId)`, ensures the context matches both organization and user.
- Purchase order and supplier routes require `Owner` or `Manager` role for mutations; `Staff` can read only.
- Organization membership service enforces: only Owners can change roles/remove members; last active Owner cannot be demoted or removed; self-removal blocked; audit events recorded for all mutations with `outcome: 'success' \| 'denied'`.

### 7.3 Organization isolation (confirmed)

- All PostgreSQL tables include `organization_id` and queries filter by it.
- Composite foreign keys on `(organization_id, id)` ensure cross-table references stay within the same organization.
- `organization_memberships_active_unique` partial unique index prevents duplicate active memberships per (organization, user).
- All service methods scope by `organizationId` and validate UUIDs.

---

## 8. FRONTEND/BACKEND INTEGRATION FINDINGS

### 8.1 Confirmed problems

**8.1.1 Port and proxy conflict (Critical)**

- `apps/web/vite.config.ts`: frontend dev server now runs on `host: '0.0.0.0'`, `port: 3000`, `allowedHosts: true`. The API proxy (`/api` → `http://localhost:3000`) was **removed**.
- `apps/api/src/server.ts`: API listens on `PORT` (default 3000).
- **Result:** Frontend and API both attempt to bind to port 3000. The frontend can no longer proxy `/api` requests to the API. CORS preflight will fail because `CORS_ORIGIN` defaults to `http://localhost:5173` but the frontend is now served from `http://localhost:3000`.

**8.1.2 Legacy modules import mocked SQLite db (Critical)**

28+ source files import `sqlite` and/or `db` from `../../db` (which resolves to `db/index.ts`, now a no-op mock):

| File | Import |
|------|--------|
| `apps/api/src/routes/index.ts` | `import { sqlite } from '../db'` |
| `apps/api/src/routes/sqlite.ts` | `import { sqlite } from '../db'` |
| `apps/api/src/modules/forecasts/repository.ts` | `import { db } from '../../db'` |
| `apps/api/src/modules/forecasts/routes.ts` | `import { sqlite } from '../../db'` |
| `apps/api/src/modules/auth/repository.ts` | dynamic `import('../../db/index.js').db` |
| `apps/api/src/modules/inventory/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/sales/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/purchase-orders/tenant-operations.ts` | `import type { db as applicationDb } from '../../db'` |
| `apps/api/src/modules/sales/routes.ts` | `import { sqlite } from '../../db'` |
| `apps/api/src/modules/purchase-orders/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/products/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/products/repository.ts` | `import { db } from '../../db'` |
| `apps/api/src/modules/users/repository.ts` | `import { db } from '../../db'` |
| `apps/api/src/modules/returns/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/replenishment/repository.ts` | `import { db } from '../../db'` |
| `apps/api/src/modules/stock-events/routes.ts` | `import { sqlite } from '../../db'` |
| `apps/api/src/modules/stock-events/repository.ts` | `import { db } from '../../db'` |
| `apps/api/src/modules/ai/routes.ts` | `import { sqlite } from '../../db'` |
| `apps/api/src/modules/purchase-orders/routes.ts` | `import { sqlite } from '../../db'` |
| `apps/api/src/modules/returns/routes.ts` | `import { sqlite } from '../../db'` |
| `apps/api/src/modules/stock-events/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/replenishment/service.ts` | `import { db, sqlite } from '../../db'` |
| `apps/api/src/modules/returns/repository.ts` | `import { db } from '../../db'` |

All of these will receive a non-functional database. Any runtime call will return empty arrays/nulls or no-op statements.

**8.1.3 `schema.sales` referenced but removed (High)**

`apps/api/src/utils/errors.integration.test.ts:469` calls `db.insert(schema.sales)`. The `sales` pgView was removed from `schema.pg.ts`. This is a TypeScript compilation error (`Property 'sales' does not exist`) and a runtime failure.

**8.1.4 Route registration is consistent (confirmed)**

`apps/api/src/routes/postgres.ts` correctly registers `/purchase-orders` with `authenticatePostgres`, `requireOrganizationContext`, and `createPostgresPurchaseOrderRouter(createPostgresPurchaseOrderService())`. The previous `unavailableBusinessRouter` placeholder is removed. All other routers (`/auth`, `/users`, `/organizations`, `/products`, `/suppliers`, `/inventory`, `/sales`, `/stock-events`, `/ai`, `/forecasts`, `/replenishments`, `/returns`) are similarly registered.

**8.1.5 Frontend API integration for purchase orders (confirmed)**

`apps/web/src/services/api/purchase-orders.ts` correctly calls `/api/purchase-orders` endpoints with `tenantApiFetch` (which sends `x-organization-id` header and `Authorization: Bearer`). All CRUD + receive + supplier + product endpoints are covered. The frontend `PurchaseOrdersPage.tsx` consumes these.

**8.1.6 Missing frontend types for new receipt fields (Medium)**

The frontend `types/index.ts` and `services/api/purchase-orders.ts` do not appear to include `deliveryNumber` or `locationId` fields for receipts, which the backend `postgresReceivePurchaseOrderSchema` supports. This is a suspected gap — frontend types may not match the backend receipt payload.

**8.1.7 Circular dependency check (confirmed — none found)**

- `organizations/postgres.ts` imports `createDefaultWarehouse` from `locations/postgres.ts`
- `locations/postgres.ts` does **not** import from `organizations/postgres.ts`
- `auth/postgres.ts` does not import from `organizations`
- No circular dependencies detected between PostgreSQL modules.

---

## 9. DEPENDENCY AND BUILD FINDINGS

### 9.1 Confirmed problems

**9.1.1 `better-sqlite3` removed but 28+ modules still import it (Critical)**

`apps/api/package.json` removed `better-sqlite3` from dependencies. The root `package.json` has `allowScripts` override for `better-sqlite3@12.11.1`, but the package is no longer a workspace dependency. Combined with the mocked `db/index.ts`, legacy SQLite modules are fully broken.

**9.1.2 Drizzle config inconsistency (Medium)**

- `apps/api/drizzle.config.ts` (SQLite): dialect `sqlite`, schema `src/db/schema.ts`, output `drizzle/`
- `apps/api/drizzle.pg.config.ts` (PostgreSQL): dialect `postgresql`, schema `src/db/schema.pg.ts`, output computed from `process.cwd()`

Two drizzle configs with different schemas and outputs. Risk of running the wrong config against the wrong database.

**9.1.3 TypeScript / Vite configuration (Low)**

- `apps/web/vite.config.ts`: removed proxy, changed port to 3000 (conflicts with API).
- Root `tsconfig.json` — not inspected in detail but present.

**9.1.4 Dependency compatibility (Low)**

- `pg: ^8.23.1` at root and `pg: ^8.12.0` in `apps/api`. Slight version mismatch but compatible.
- `drizzle-orm: ^0.45.3` in `apps/api`.
- `typescript: ^6.0.3` at root (unusually new — may have compatibility issues with some type definitions).

### 9.2 Build verification (not performed — read-only audit)

No `npm run build` or `tsc --noEmit` was executed per restrictions. Build consistency cannot be confirmed without running commands (which is prohibited).

---

## 10. CRITICAL ERRORS

| # | Severity | File | Line | Problem | Why it matters | Recommended correction |
|---|----------|------|------|---------|----------------|------------------------|
| C1 | Critical | `apps/api/src/db/index.ts` | entire file | SQLite database replaced with no-op mock; `better-sqlite3` removed from `package.json` | All 28+ legacy modules importing `sqlite`/`db` from `../../db` will fail at runtime with empty/null results | Restore real `better-sqlite3` SQLite connection OR migrate all legacy modules to PostgreSQL; do not ship a mocked database |
| C2 | Critical | `apps/api/src/db/postgres.ts` | 64 | `ssl: false` for Cloud SQL host-based connections | Cloud SQL requires SSL/TLS; connections will fail; credentials/data exposed | Set `ssl` to require TLS with appropriate CA/cert configuration for Cloud SQL |
| C3 | Critical | `apps/api/drizzle/pg/0000_shiny_jack_murdock.sql` | multiple | Migration file modified after being applied to Cloud SQL (`po_receipt_unique` constraint→index, `receipt_quantity_sum` `::bigint` casts, FK renamed) | File no longer matches live database; re-running migrations or `drizzle-kit` will drift from actual schema | Restore migration file to committed version OR document the drift; do not re-apply |
| C4 | Critical | `apps/api/drizzle/meta/_journal.json` | entire file | Migration history rewritten: sqlite dialect + 8 entries replaced by postgresql + 2 entries | Destructive loss of migration history; journal no longer reflects applied migrations | Restore journal to committed version |
| C5 | Critical | `.env` (missing) | — | No `.env` file; `SQL_HOST`/`SQL_DB_NAME`/`SQL_USER`/`SQL_PASSWORD` all blank in `.env.example` | `app.ts` and `postgres.ts` throw at import time without PostgreSQL config; application cannot start | Provide `.env` with complete Cloud SQL credentials (do not commit it) |
| C6 | Critical | `apps/web/vite.config.ts` + `apps/api/src/server.ts` | — | Frontend on port 3000, API on port 3000, proxy removed, CORS_ORIGIN default `:5173` | Port conflict; frontend cannot reach API; CORS failures | Assign distinct ports; restore API proxy or update CORS_ORIGIN to `:3000` |

---

## 11. WARNINGS

| # | Severity | File | Line | Problem | Why it matters | Recommended correction |
|---|----------|------|------|---------|----------------|------------------------|
| W1 | High | `apps/api/src/utils/errors.integration.test.ts` | 469 | References `schema.sales` which was removed from `schema.pg.ts` | TypeScript compile error; test cannot run | Replace `schema.sales` with `schema.saleTransactions`/`schema.saleItems`, or remove the test |
| W2 | High | `apps/api/src/db/postgres.ts` | top level | Module throws immediately if PostgreSQL env vars missing; no graceful fallback | Prevents conditional loading; breaks any importer when config absent | Lazy-initialize the pool or provide a clear "not configured" error at route registration time, not module load |
| W3 | High | `apps/api/src/db/postgres.ts` | `createAdminPostgresClient` | Creates a new admin pool on every `withAdminAdvisoryLock` call | Pool churn under frequent migration/lock usage | Reuse a singleton admin pool |
| W4 | High | `apps/api/drizzle.pg.config.ts` | `migrationsOutDir` | Output path derived from `process.cwd()` | Migrations may be written to wrong location if invoked from non-root directory | Hard-code `apps/api/drizzle/pg` as the output directory |
| W5 | Medium | `apps/api/src/config/env.ts` | 29 | `JWT_SECRET` optional (no production enforcement) | Weak or missing JWT secret in production weakens authentication | Require `JWT_SECRET` (min 32 chars) when `NODE_ENV=production` |
| W6 | Medium | `apps/api/src/modules/purchase-orders/schema.ts` | 76-90 | `postgresReceivePurchaseOrderSchema.items` is `.optional()` | Allows empty receipt payloads; service handles it but schema is permissive | Make `items` required if a receipt must always contain items |
| W7 | Medium | `apps/api/src/middleware/organization-context-postgres.ts` | 36 | Re-exports `authenticatePostgres` | Confusing import surface; re-export could mask the real source | Remove re-export; import `authenticatePostgres` directly from `auth-postgres` |
| W8 | Low | `apps/api/src/db/postgres.ts` | `withAdminAdvisoryLock` | `createAdminPostgresClient()` creates new pool per call | Inefficient; connection churn | See W3 |
| W9 | Low | `apps/api/drizzle/pg/0001_sale_idempotency.sql` | 20 | Missing newline at end of file (added in working tree) | Cosmetic; minor | Ensure trailing newline |

---

## 12. MISSING IMPLEMENTATIONS

| # | Area | File | Description |
|---|------|------|-------------|
| M1 | Frontend types | `apps/web/src/types/index.ts` | No `deliveryNumber` or `locationId` fields on receipt/purchase-order types; backend `postgresReceivePurchaseOrderSchema` supports them |
| M2 | Sales view replacement | `apps/api/src/db/schema.pg.ts` | `sales` pgView removed with no replacement; any reporting/query code expecting a `sales` view will break |
| M3 | `.env` file | repo root | No `.env` file present; Cloud SQL credentials must be supplied before the app can start |
| M4 | Test database setup | `apps/api/` | No committed test `.env` or CI configuration for `INVENTIX_TEST_DATABASE_URL`; `pg-test-guard` requires a dedicated test database that must be provisioned externally |

---

## 13. RECOMMENDED FIXES IN PRIORITY ORDER

### P0 — Must fix before testing or GitHub sync

1. **Restore SQLite database or migrate legacy modules to PostgreSQL** (`apps/api/src/db/index.ts`, `apps/api/package.json`)
   - Either restore a real `better-sqlite3` connection in `db/index.ts` (re-add dependency), OR migrate all 28+ importing modules to use `./db/postgres`. Do not ship a mocked database.

2. **Enable SSL for Cloud SQL** (`apps/api/src/db/postgres.ts:64`, `apps/api/drizzle.pg.config.ts`)
   - Set `ssl` to require TLS with Cloud SQL server certificate validation. Do not use `ssl: false`.

3. **Restore migration files to committed versions** (`apps/api/drizzle/pg/0000_shiny_jack_murdock.sql`, `0001_sale_idempotency.sql`)
   - Since both migrations are already applied to Cloud SQL, the working-tree files must match the committed versions that were applied. Do not modify migration files to match a different DB state.

4. **Restore migration journal** (`apps/api/drizzle/meta/_journal.json`)
   - Restore to the committed version (sqlite dialect, 8 entries) to preserve migration history.

5. **Provide `.env` with Cloud SQL credentials** (repo root, not committed)
   - The app cannot start without `SQL_HOST`/`SQL_DB_NAME`/`SQL_USER`/`SQL_PASSWORD` (or `DATABASE_URL`). `.env.example` must be merged into a local `.env`.

6. **Fix frontend/API port and proxy conflict** (`apps/web/vite.config.ts`, `apps/web/package.json`, `.env.example`)
   - Assign frontend a different port (e.g., 5173) or restore the `/api` proxy to `http://localhost:3000`. Update `CORS_ORIGIN` default to match the frontend origin.

### P1 — Fix before testing

7. **Fix `errors.integration.test.ts` reference to removed `schema.sales`** (`apps/api/src/utils/errors.integration.test.ts:469`)
   - Replace with `schema.saleTransactions`/`schema.saleItems`, or remove the test.

8. **Lazy-initialize PostgreSQL pool** (`apps/api/src/db/postgres.ts`)
   - Avoid throwing at module import time when PostgreSQL is not configured.

9. **Reuse admin pool** (`apps/api/src/db/postgres.ts`, `createAdminPostgresClient` / `withAdminAdvisoryLock`)
   - Avoid creating a new pool per advisory-lock call.

10. **Fix drizzle.pg.config.ts output directory** (`apps/api/drizzle.pg.config.ts`)
    - Hard-code output to `apps/api/drizzle/pg` instead of `cwd`-relative path.

### P2 — Fix before production

11. **Require `JWT_SECRET` in production** (`apps/api/src/config/env.ts`)
12. **Make `postgresReceivePurchaseOrderSchema.items` required** (`apps/api/src/modules/purchase-orders/schema.ts`)
13. **Remove `authenticatePostgres` re-export** (`apps/api/src/middleware/organization-context-postgres.ts`)
14. **Add frontend types for `deliveryNumber`/`locationId`** (`apps/web/src/types/index.ts`)
15. **Add replacement for removed `sales` view or remove all references**

### P3 — Housekeeping (preserve, do not delete)

16. Remove or exclude from commit: `0000_shiny_jack_murdock.sql.pre-reorder-20261117.bak`, `tmp-inspect-sqlite.cjs`, `temp_0003_head.sql`, `tatus --short`, `drizzle-kit-0.31.11.tgz`, `drizzle-recovery-backup/`
17. Investigate `drizzle-recovery-backup/` directory contents before deciding.

---

## CONCLUSION

The Inventix codebase is **not ready for testing or GitHub synchronization** in its current state. The AI Studio update introduced a functional PostgreSQL implementation with organization membership and purchase-order services, but it also:

- **Broke the SQLite fallback** (mocked `db/index.ts` + removed dependency) that 28+ legacy modules depend on
- **Disabled SSL for Cloud SQL**, which will prevent connections
- **Modified migration files after they were applied** to Cloud SQL, creating file-vs-database inconsistency
- **Destroyed migration journal history**
- **Created a frontend/API port conflict** with no proxy
- **Left `.env` credentials unprovided**, so the app cannot start

The PostgreSQL code itself (schema, services, routes, middleware, auth, organization isolation) is well-written and internally consistent. The primary blockers are infrastructure/configuration issues (SSL, env, port, migrations) and the broken SQLite compatibility layer. Addressing the P0 and P1 items above is required before any testing or GitHub sync.

---

**Audit performed read-only. No files were modified, deleted, or staged. No database connections were made. No secrets were exposed.**