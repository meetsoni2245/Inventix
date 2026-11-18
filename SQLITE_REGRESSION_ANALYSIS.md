# SQLITE REGRESSION ANALYSIS

**Project:** `C:\Users\ggmad\Inventix`
**Investigation type:** Strictly read-only
**Date:** 2026-11-18
**Subject:** Impact of replacing the real SQLite database with a no-op implementation in `apps/api/src/db/index.ts`

---

## 1. CURRENT IMPLEMENTATION: NO-OP MOCK

### File: `apps/api/src/db/index.ts` (working tree)

The file has been replaced with a mocked implementation:

```ts
// MOCKED — better-sqlite3 stripped for container compatibility
console.warn('[AI Studio] SQLite (better-sqlite3) not connected — using mock');
```

- `sqlite` export: a no-op object where `prepare()` returns a no-op statement, `exec`/`pragma`/`close` return `sqlite`, and `transaction` executes the function immediately without any database transaction.
- `db` export: a Proxy that returns `null` / empty arrays / no-op objects for every Drizzle ORM method (`select`, `insert`, `update`, `delete`, `query`, `prepare`, etc.).
- No `better-sqlite3` connection is ever opened. No `DATABASE_URL` is read. No `pragma('foreign_keys = ON')` is executed.

### Previous implementation (committed at `HEAD`)

```ts
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';
import { getDatabaseDriver } from './driver';
import { resolveDatabasePath } from '../config/database-path';
import { loadEnvironmentFiles } from '../config/env-loader';
import { getTestDbPath } from '../utils/test-db-guard';

loadEnvironmentFiles();

const configuredDatabaseUrl = process.env.DATABASE_URL;
if (getDatabaseDriver(configuredDatabaseUrl) === 'postgres') {
  throw new Error('PostgreSQL DATABASE_URL cannot use the SQLite archive entrypoint...');
}

let dbPath: string;
// ... resolves test / explicit / default path ...
sqlite.pragma('foreign_keys = ON');
export const sqlite = new Database(dbPath);
export const db: BetterSQLite3Database<typeof schema> = drizzle(sqlite, { schema });
```

**What was lost:**
- Real `better-sqlite3` database file connection (default: `database/inventix.db`)
- Foreign key enforcement (`pragma('foreign_keys = ON')`)
- Directory auto-creation for the database path
- Test database guard (`getTestDbPath()`)
- `DATABASE_URL`-driven path resolution
- Driver-gating: the old code threw if `DATABASE_URL` pointed to PostgreSQL, directing callers to `./db/postgres`

---

## 2. IMPORT DEPENDENCY MAP

### Files that import from `../../db` (the mocked module) — 28 total

These are grouped by module:

#### Routes (SQLite variants — NOT registered in running Express app)
| File | Imports | Used by running app? |
|------|---------|---------------------|
| `apps/api/src/routes/index.ts` | `import { sqlite } from '../db'` | No — `app.ts` loads `./routes/postgres` |
| `apps/api/src/routes/sqlite.ts` | `import { sqlite } from '../db'` | No — `app.ts` loads `./routes/postgres` |

#### Route files within modules (SQLite variants — NOT registered)
| File | Imports | Used by running app? |
|------|---------|---------------------|
| `apps/api/src/modules/forecasts/routes.ts` | `import { sqlite } from '../../db'` | No |
| `apps/api/src/modules/ai/routes.ts` | `import { sqlite } from '../../db'` | No |
| `apps/api/src/modules/stock-events/routes.ts` | `import { sqlite } from '../../db'` | No |
| `apps/api/src/modules/replenishment/routes.ts` | `import { sqlite } from '../../db'` | No |
| `apps/api/src/modules/purchase-orders/routes.ts` | `import { sqlite } from '../../db'` | No |
| `apps/api/src/modules/sales/routes.ts` | `import { sqlite } from '../../db'` | No |
| `apps/api/src/modules/returns/routes.ts` | `import { sqlite } from '../../db'` | No |

#### Service files (SQLite variants — NOT registered)
| File | Imports | Used by running app? |
|------|---------|---------------------|
| `apps/api/src/modules/auth/service.ts` | `import type { db } from '../../db'` | No |
| `apps/api/src/modules/inventory/service.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/products/service.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/sales/service.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/stock-events/service.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/replenishment/service.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/returns/service.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/purchase-orders/service.ts` | `import { db, sqlite } from '../../db'` | No |

#### Repository files (SQLite variants — NOT registered)
| File | Imports | Used by running app? |
|------|---------|---------------------|
| `apps/api/src/modules/auth/repository.ts` | `import type { db } from '../../db'` | No |
| `apps/api/src/modules/forecasts/repository.ts` | `import { db } from '../../db'` | No |
| `apps/api/src/modules/inventory/repository.ts` | `import { db } from '../../db'` | No |
| `apps/api/src/modules/products/repository.ts` | `import { db } from '../../db'` | No |
| `apps/api/src/modules/sales/repository.ts` | `import { db, sqlite } from '../../db'` | No |
| `apps/api/src/modules/stock-events/repository.ts` | `import { db } from '../../db'` | No |
| `apps/api/src/modules/users/repository.ts` | `import { db } from '../../db'` | No |
| `apps/api/src/modules/replenishment/repository.ts` | `import { db } from '../../db'` | No |
| `apps/api/src/modules/returns/repository.ts` | `import { db } from '../../db'` | No |

#### Other files
| File | Imports | Used by running app? |
|------|---------|---------------------|
| `apps/api/src/modules/purchase-orders/tenant-operations.ts` | `import type { db as applicationDb } from '../../db'` | No |
| `apps/api/src/modules/auth/service.test.ts` | `import type * as dbModule from '../../db'` | Test only |

### Files that import from `../../db/postgres` (the REAL PostgreSQL module) — actively used

These are the modules registered in `apps/api/src/routes/postgres.ts`:

| File | Imports | Used by running app? |
|------|---------|---------------------|
| `apps/api/src/modules/auth/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/users/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/organizations/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/products/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/suppliers/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/inventory/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/sales/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/stock-events/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/forecasts/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/replenishment/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/returns/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/purchase-orders/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |
| `apps/api/src/modules/ai/postgres.ts` | `import { db } from '../../db/postgres'` | **Yes** |

### Route registration (what actually runs)

`apps/api/src/app.ts` loads only `./routes/postgres`, which registers:

| Route | Module | Backend |
|-------|--------|---------|
| `/auth` | `modules/auth/postgres-routes` | PostgreSQL |
| `/users` | `modules/users/postgres-routes` | PostgreSQL |
| `/organizations` | `modules/organizations/onboarding-routes` + `modules/organizations/postgres` | PostgreSQL |
| `/products` | `modules/products/postgres-routes` | PostgreSQL |
| `/suppliers` | `modules/suppliers/postgres-routes` | PostgreSQL |
| `/inventory` | `modules/inventory/postgres-routes` | PostgreSQL |
| `/sales` | `modules/sales/postgres-routes` | PostgreSQL |
| `/stock-events` | `modules/stock-events/postgres-routes` | PostgreSQL |
| `/ai` | `modules/ai/postgres-routes` | PostgreSQL |
| `/forecasts` | `modules/forecasts/postgres-routes` | PostgreSQL |
| `/replenishments` | `modules/replenishment/postgres-routes` | PostgreSQL |
| `/returns` | `modules/returns/postgres-routes` | PostgreSQL |
| `/purchase-orders` | `modules/purchase-orders/postgres-routes` | PostgreSQL |

**None of the SQLite-dependent files above are imported by the running Express application.**

---

## 3. RUNTIME FAILURE SCENARIOS

### Confirmed failures (will happen if triggered)

#### F1: Any import of a SQLite-dependent module returns a non-functional database

If any of the 28 files importing from `../../db` are loaded at runtime, they receive the mocked `sqlite`/`db`. Every database operation silently returns `null`, `[]`, or `0 changes`. No errors are thrown — failures are **silent data loss**.

**Example failure chain:**
1. A route handler calls `service.findAll(organizationId)`
2. `service.ts` calls `db.select().from(schema.xxx).where(...)` on the mocked `db`
3. The Proxy returns `{ where: () => ({ get: () => null, all: () => [] }) }`
4. The route returns `[]` or `null` — the client sees "no data" instead of an error

This is worse than a crash because it produces **silently incorrect responses**.

#### F2: `apps/api/src/modules/auth/service.ts` and `repository.ts`

These import `type { db } from '../../db'`. While they use `type` imports (erased at compile time), if the runtime code path ever uses the value (not just the type), it will receive the mocked database. Currently, `auth/postgres.ts` and `auth/postgres-routes.ts` do NOT import from `auth/service.ts` or `auth/repository.ts`, so this is dormant code.

#### F3: `apps/api/src/modules/purchase-orders/service.ts` and `tenant-operations.ts`

These import `db` and `sqlite` from `../../db` as values (not just types). `service.ts` re-exports `createPurchaseOrderService` from `service-factory.ts`. If `service-factory.ts` creates operations using the mocked `db`, every purchase-order operation through the SQLite service would silently fail.

However, `routes/postgres.ts` uses `modules/purchase-orders/postgres` (the PostgreSQL service), NOT `modules/purchase-orders/service`. So this is dormant in the running app.

#### F4: TypeScript compilation includes all 28 files

`apps/api/tsconfig.json`:
```json
{ "include": ["src/**/*"], "exclude": ["src/**/*.test.ts"] }
```

All 28 files are compiled. If `better-sqlite3` is not installed (it was removed from `apps/api/package.json`), TypeScript may still resolve `import type Database from 'better-sqlite3'` — but since it's a `type`-only import in `db/index.ts`, compilation may succeed. However, the runtime module would fail if `better-sqlite3` were actually required at import time (it's not, since the mock doesn't construct a real `Database`).

### Theoretical risks (possible but not currently triggered)

| Risk | Likelihood | Impact |
|------|------------|--------|
| A developer or future PR imports `routes/sqlite.ts` or `routes/index.ts` | Medium | The running app would start using the mocked database for all legacy routes |
| A test file imports a SQLite service/repository directly | Medium | Tests would silently return empty data, producing false passes |
| `tsc --build` or CI type-checking fails due to missing `better-sqlite3` | Low | Build breaks |
| The `console.warn` in `db/index.ts` executes when any importing module loads | N/A (side effect only) | Noise in logs, no functional impact |

---

## 4. ROUTES AND FEATURES AFFECTED

### Routes NOT affected (running app uses PostgreSQL)

All routes registered in `routes/postgres.ts` are fully functional against PostgreSQL:
- `/auth`, `/users`, `/organizations`, `/products`, `/suppliers`, `/inventory`
- `/sales`, `/stock-events`, `/ai`, `/forecasts`, `/replenishments`, `/returns`
- `/purchase-orders`

### Routes affected (dormant SQLite implementations, not registered)

The following legacy route files exist but are NOT mounted in the Express app:

| Legacy route file | Feature | Status |
|------------------|---------|--------|
| `routes/sqlite.ts` | All legacy business routes | Not mounted |
| `routes/index.ts` | Legacy API router (createApiRouter) | Not mounted |
| `modules/purchase-orders/routes.ts` | Legacy purchase-order routes | Not mounted |
| `modules/sales/routes.ts` | Legacy sales routes | Not mounted |
| `modules/inventory/routes.ts` | Legacy inventory routes | Not mounted |
| `modules/products/routes.ts` | Legacy products routes | Not mounted |
| `modules/stock-events/routes.ts` | Legacy stock-events routes | Not mounted |
| `modules/forecasts/routes.ts` | Legacy forecasts routes | Not mounted |
| `modules/replenishment/routes.ts` | Legacy replenishment routes | Not mounted |
| `modules/returns/routes.ts` | Legacy returns routes | Not mounted |
| `modules/ai/routes.ts` | Legacy AI routes | Not mounted |
| `modules/auth/routes.ts` | Legacy auth routes | Not mounted |

**Confirmed:** None of these routes are reachable in the running application because `app.ts` exclusively loads `./routes/postgres`.

---

## 5. EXISTING POSTGRESQL REPLACEMENTS

Every module with a SQLite-dependent file has a corresponding PostgreSQL implementation:

| Module | SQLite file(s) | PostgreSQL replacement | Registered in `routes/postgres.ts`? |
|--------|---------------|----------------------|-------------------------------------|
| auth | `service.ts`, `repository.ts`, `routes.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| users | `repository.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| products | `service.ts`, `repository.ts`, `routes.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| suppliers | (SQLite routes exist) | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| inventory | `service.ts`, `repository.ts`, `routes.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| sales | `service.ts`, `routes.ts`, `repository.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| stock-events | `service.ts`, `routes.ts`, `repository.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| forecasts | `service.ts` (via routes), `repository.ts`, `routes.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| replenishment | `service.ts`, `routes.ts`, `repository.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| returns | `service.ts`, `routes.ts`, `repository.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| purchase-orders | `service.ts`, `routes.ts`, `tenant-operations.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| ai | `routes.ts` | `postgres.ts`, `postgres-routes.ts` | **Yes** |
| organizations | — | `postgres.ts`, `onboarding-routes.ts` | **Yes** |
| locations | — | `postgres.ts` | N/A (used internally by organizations/purchase-orders) |

**All active routes have PostgreSQL replacements.** No route is missing a PostgreSQL equivalent.

---

## 6. MISSING POSTGRESQL REPLACEMENTS

None found for routes. All 13 business domains registered in `routes/postgres.ts` have PostgreSQL implementations.

However, there are two non-route gaps:

| Gap | File | Description |
|-----|------|-------------|
| `schema.sales` view removed | `apps/api/src/db/schema.pg.ts` | The `pgView('sales', ...)` was removed. `apps/api/src/utils/errors.integration.test.ts:469` references `schema.sales`, which no longer exists — TypeScript error + runtime failure if executed. |
| No PostgreSQL `organization-onboarding` via SQLite path | `modules/organizations/onboarding-routes.ts` | The `onboarding-routes.ts` uses a generic `OrganizationOnboardingService` interface; the running app passes `createPostgresOrganizationOnboardingService()`. No SQLite conflict here. |

---

## 7. TEMPORARY COMPATIBILITY OPTIONS

### Option A: Restore the real SQLite `db/index.ts` temporarily

**Would it work?** Yes, but with caveats:

1. `better-sqlite3` was removed from `apps/api/package.json`. It would need to be re-added (but the user said "Do not install dependencies" — this is a read-only investigation, so we're only identifying the need, not acting).

2. The old `db/index.ts` throws if `DATABASE_URL` is a PostgreSQL URL:
   ```ts
   if (getDatabaseDriver(configuredDatabaseUrl) === 'postgres') {
     throw new Error('PostgreSQL DATABASE_URL cannot use the SQLite archive entrypoint...');
   }
   ```
   This means if both `SQL_HOST`/`DATABASE_URL` (PostgreSQL) AND the SQLite path are configured, importing `db/index.ts` throws. The app would fail to start.

3. The old code reads `DATABASE_URL` and resolves a file path. If no `DATABASE_URL` is set, it defaults to `database/inventix.db`. This file exists locally.

4. `app.ts` does NOT import `db/index.ts`. It imports `db/postgres` indirectly via `routes/postgres.ts`. So restoring `db/index.ts` would NOT conflict with `app.ts`'s PostgreSQL initialization — `app.ts` never touches `db/index.ts`.

**Verdict:** Restoring SQLite temporarily would preserve legacy module functionality IF those modules were imported. But since they're not imported by the running app, there's no runtime benefit. It would only help if:
- Tests import SQLite services/repositories directly, OR
- A future code change mounts `routes/sqlite.ts` or `routes/index.ts`

### Option B: Dual-driver `db/index.ts` (SQLite + PostgreSQL)

Make `db/index.ts` export both `sqlite` (real) and `pg` (from `./postgres`), letting callers choose. This is the cleanest temporary bridge but requires code changes.

### Option C: Leave as-is (no-op mock)

The running app works fine because it never imports `db/index.ts`. The only impact is:
- 28 files are dormant broken code
- Tests importing those files will fail/silently pass
- TypeScript compilation includes them

---

## 8. SAFEST MINIMAL REPAIR PLAN

### Recommended architecture (temporary bridge)

**Do not restore SQLite permanently.** The project is migrating to PostgreSQL-only. Instead:

1. **Keep `db/index.ts` as a re-export shim** that imports from `./postgres` and re-exports as `sqlite`/`db` aliases for backward compatibility. This lets the 28 importing modules compile and load without errors, while they all actually use PostgreSQL.

   ```ts
   // apps/api/src/db/index.ts — temporary compatibility shim
   export { db, pgPool, closePostgresPool } from './postgres';
   export const sqlite = db; // alias for backward compatibility
   ```

   Wait — `db/index.ts` currently imports `./schema` (SQLite schema), while `./postgres` imports `./schema.pg` (PostgreSQL schema). These are different schema objects. A simple re-export would cause type mismatches in modules that import `schema` from `../../db/schema` (SQLite) vs `../../db/schema.pg` (PostgreSQL).

2. **Better approach: Leave `db/index.ts` mocked but mark all 28 importing modules for migration.** The 28 files import from `../../db/schema` (SQLite schema) which is DIFFERENT from `../../db/schema.pg` (PostgreSQL schema). Simply re-exporting PostgreSQL's `db` would break type compatibility.

3. **Safest minimal repair:** Since the running app never imports `db/index.ts`, the safest minimal action is:
   - **Leave `db/index.ts` as-is (mocked)** — it causes no runtime failure in the running app
   - **Add `better-sqlite3` back to `apps/api/package.json` dependencies** (without installing) so the import doesn't fail if someone restores the real implementation
   - **Migrate each of the 28 importing modules** to use `../../db/postgres` + `../../db/schema.pg` instead of `../../db` + `../../db/schema`
   - **Delete or archive** `routes/sqlite.ts`, `routes/index.ts`, and the legacy `service.ts`/`repository.ts`/`routes.ts` files once their PostgreSQL equivalents are confirmed active

### Immediate actions (no code changes needed yet — read-only audit)

1. Confirm no test imports SQLite services directly (only `auth/service.test.ts` uses `type` import from `../../db`, which is erased at compile time)
2. Confirm `routes/sqlite.ts` and `routes/index.ts` are not imported anywhere (confirmed: zero matches)
3. Document that `app.ts` → `routes/postgres.ts` → only PostgreSQL modules → no SQLite dependency in the critical path

---

## 9. CONCLUSION

| Question | Answer |
|----------|--------|
| Does the running Express app use the mocked SQLite database? | **No.** `app.ts` loads `./routes/postgres`, which exclusively uses `./db/postgres`. |
| Will any route fail at runtime due to the no-op SQLite? | **No confirmed failures.** All active routes use PostgreSQL. |
| Will any test fail due to the no-op SQLite? | **Only if a test imports a SQLite service/repository directly.** Only `auth/service.test.ts` imports from `../../db`, and only as a `type` import (erased at compile time). |
| Are there PostgreSQL replacements for all affected modules? | **Yes.** Every module has a `postgres.ts` + `postgres-routes.ts` pair registered in `routes/postgres.ts`. |
| Would restoring SQLite temporarily help? | **Marginally.** It would only help if legacy routes/tests are imported. It would not conflict with `app.ts`'s PostgreSQL initialization. |
| What is the smallest safe correction? | **Leave `db/index.ts` mocked** (no runtime impact), migrate the 28 importing modules to PostgreSQL over time, and re-add `better-sqlite3` to `package.json` only if a real SQLite restoration is later desired. |

**Confirmed failures: 0** (in the running Express application).
**Theoretical risks: Silent data loss if any of the 28 dormant SQLite modules are ever imported at runtime.**