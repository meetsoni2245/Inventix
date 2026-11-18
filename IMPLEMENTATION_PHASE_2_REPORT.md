# INVENTIX - IMPLEMENTATION PHASE 2 REPORT: POSTGRESQL INFRASTRUCTURE HARDENING

**Date:** 2026-11-18
**Project:** `C:\Users\ggmad\Inventix`
**Engineer:** Senior Backend Engineer & PostgreSQL Specialist
**Status:** Completed & Validated

---

## 1. Executive Summary

Phase 2 of the PostgreSQL infrastructure migration implemented robust database connectivity, enforced connection security and TLS validation compatible with Google Cloud SQL, decoupled privileged migration credentials from runtime application accounts, eliminated connection churn via connection pool lifecycle management, and introduced comprehensive regression tests.

Following the initial Phase 2 implementation, a concurrency fix was added for the shared PostgreSQL admin pool lifecycle:
1. Every operation accessing the shared admin pool (including `withAdminAdvisoryLock()`, migrations, and standalone administrative clients) now acquires and releases an explicitly tracked lease (`AdminPoolLease`).
2. Leases are guaranteed to be released in `finally` blocks, including when connection acquisition, advisory lock query execution, or callbacks fail.
3. `closeAdminPostgresPools()` was upgraded to an explicit shutdown operation that safely drains all active operations before ending the pool.
4. Active operations are protected against premature pool termination; closing one client handle while an advisory lock callback is running does not destroy the pool under active queries.
5. Reference counting and lease tracking are bound to specific pool instance generations (`instanceId`), preventing stale client handles from decrementing or affecting newly created pools.
6. Repeated `.close()` calls on any client handle are strictly idempotent.
7. Explicit separation of runtime and migration credentials was enforced across both Cloud SQL and connection-string configurations in production.

All changes were implemented using surgical modifications, preserving the active PostgreSQL Express architecture (`app.ts → routes/postgres → db/postgres`), preserving dormant legacy SQLite modules without regression, and strictly respecting all migration history protection rules.

---

## 2. Files Modified

| File | Status | Description of Changes |
|---|---|---|
| `apps/api/src/db/postgres.ts` | Modified | Rewritten with lazy pool initialization, proxy exports (`pgPool`, `db`), secure TLS configuration supporting Cloud SQL and Cloud SQL Auth Proxy/local dev, consistent connection-string TLS parsing, client cert/key pair validation, generation-tracked `AdminPoolLease` management, draining on `closeAdminPostgresPools()`, transaction rollback prior to advisory unlock, graceful health check, and zero credential leakage. |
| `apps/api/src/config/env.ts` | Modified | Added validation for `SQL_SSL`, `SQL_SSL_CA`, `SQL_SSL_CERT`, `SQL_SSL_KEY`, `SQL_SSL_REJECT_UNAUTHORIZED`, and `ADMIN_DATABASE_URL`. Rejects `SQL_SSL=false` and `SQL_SSL_REJECT_UNAUTHORIZED=false` in production. Validates client cert/key completeness. Enforces runtime vs. admin credential separation (`SQL_USER !== SQL_ADMIN_USER` and `DATABASE_URL !== ADMIN_DATABASE_URL` in production). Requires complete admin credentials for Cloud SQL migrations in production. |
| `apps/api/src/config/env-loader.ts` | Modified | Updated database assignment validation to check both `DATABASE_URL` and `ADMIN_DATABASE_URL` against malformed export syntax while preserving existing environment variables. |
| `apps/api/src/config/database-path.ts` | Modified | Added explicit path exports for `API_PG_SCHEMA_PATH`, `DRIZZLE_PG_MIGRATIONS_PATH`, and `DRIZZLE_PG_OUTPUT_PATH` to eliminate cwd-dependent path calculations. |
| `apps/api/drizzle.pg.config.ts` | Modified | Replaced hard-coded `ssl: false` with `buildSslConfig(sqlHost)` and linked migration out directory directly to `DRIZZLE_PG_MIGRATIONS_PATH`. |
| `.env.example` | Modified | Documented TLS options (`SQL_SSL`, `SQL_SSL_CA`, `SQL_SSL_CERT`, `SQL_SSL_KEY`, `SQL_SSL_REJECT_UNAUTHORIZED`), `ADMIN_DATABASE_URL`, and security guidelines for account separation between runtime application and migration roles. |
| `apps/api/.env.example` | Modified | Mirrored root `.env.example` PostgreSQL and TLS configuration documentation. |
| `apps/api/package.json` | Modified | Added `"test:infra"` script (`set NODE_ENV=test && tsx --test src/config/env.test.ts src/db/postgres.test.ts`) and integrated `postgres.test.ts` into the test suite. |
| `apps/api/src/config/env.test.ts` | Modified | Added 21 automated test cases covering in-process defaults and isolated child-process testing for Cloud SQL runtime requirements, admin credentials, production separation, client cert/key validation, and SSL validation. |
| `apps/api/src/db/postgres.test.ts` | Modified | Added 37 automated unit and concurrency test cases testing `isLocalHost`, `buildSslConfig`, `buildPoolConfig`, `resolveCloudSqlRuntimeConfig`, admin pool lease draining/cleanup, reference-counted `createAdminPostgresClient().close()`, advisory lock lifecycle, rollback handling, error cleanup, and stale handle isolation. |

---

## 3. Problems Fixed

### 3.1 Untracked Admin Pool Usage in `withAdminAdvisoryLock()`
- **Problem:** `withAdminAdvisoryLock()` previously accessed the shared admin pool directly via `ensureAdminPool()`, bypassing active reference tracking. If an admin client closed while an advisory lock was executing, the pool could be prematurely ended while operations were running.
- **Fix:** Both `withAdminAdvisoryLock()` and `createAdminPostgresClient()` now acquire an `AdminPoolLease` via `acquireAdminPoolLease()`. The lease tracks active operations on the specific pool instance and releases in an outer `finally` block regardless of whether connection acquisition, advisory locking, or callbacks succeed or fail.

### 3.2 Safe Draining During Admin Pool Shutdown
- **Problem:** `closeAdminPostgresPools()` previously terminated the pool immediately without checking whether operations were in flight.
- **Fix:** `closeAdminPostgresPools()` unlinks the current pool instance from new incoming requests, marks the instance as `draining`, and creates a drain promise. If operations are active, it awaits their completion before calling `pool.end()`. Concurrent shutdown calls share the same drain promise without race conditions.

### 3.3 Stale Client Handles Across Pool Generations
- **Problem:** Stale client handles closing after a pool was recreated could decrement global reference counters and prematurely terminate newly created pools.
- **Fix:** Leases and reference counts are bound to the `AdminPoolInstance` generation (`instanceId`). Closing a stale handle decrements leases only on the instance that created it, with zero impact on subsequent pools. Repeated calls to `.close()` are idempotent.

### 3.4 Hard-coded Insecure SSL & Production TLS Bypass Attempts
- **Problem:** `postgres.ts` and `drizzle.pg.config.ts` previously hard-coded `ssl: false`.
- **Fix:** In `NODE_ENV=production`, `SQL_SSL=false` and `SQL_SSL_REJECT_UNAUTHORIZED=false` are strictly rejected. Remote connections over connection strings validate that `sslmode=disable` is not present and enforce TLS. Full certificate validation is supported via `SQL_SSL_CA`, `SQL_SSL_CERT`, and `SQL_SSL_KEY`.

### 3.5 Consistent SSL Application for Connection Strings and Host Options
- **Problem:** When connecting via connection string (`DATABASE_URL`), TLS options were previously ignored unless `SQL_SSL_CA` was set.
- **Fix:** `buildPoolConfig` extracts the host/socket target from `connectionString` (including `?host=/cloudsql/...`) and evaluates `buildSslConfig(targetHost)`. The resulting SSL configuration is explicitly passed to `pg.PoolConfig.ssl`.

### 3.6 Identification of Local Docker and Cloud SQL Auth Proxy Connections
- **Problem:** Forcing TLS unconditionally on `localhost` or `127.0.0.1` breaks local Docker Compose development and Cloud SQL Auth Proxy sidecars (which terminate unencrypted TCP locally and handle mTLS upstream to Google Cloud SQL).
- **Fix:** `isLocalHost(targetHost)` identifies `localhost`, `127.0.0.1`, `::1`, and unix domain sockets (`/cloudsql/...`). For verified local targets, unencrypted communication is permitted when `SQL_SSL` is not explicitly set to `'true'` and certificates are not configured.

### 3.7 Incomplete Client Certificate/Key Combinations
- **Problem:** Providing `SQL_SSL_CERT` without `SQL_SSL_KEY`, or vice versa, resulted in partial mTLS state and ambiguous runtime failures.
- **Fix:** Both `env.ts` and `postgres.ts` validate that `SQL_SSL_CERT` and `SQL_SSL_KEY` must either both be present or both omitted.

### 3.8 Separation of Runtime and Migration Credentials in Production
- **Problem:** In production, using the runtime application account for DDL migrations violates least privilege.
- **Fix:**
  - For Cloud SQL: `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` are strictly required in production when runtime credentials are set, and `SQL_USER !== SQL_ADMIN_USER` is enforced.
  - For connection strings: In production, `ensureAdminPool()` requires `ADMIN_DATABASE_URL` and strictly rejects falling back to the runtime `DATABASE_URL`. `DATABASE_URL !== ADMIN_DATABASE_URL` is enforced.

---

## 4. Tests Executed & Results

Focused test execution was performed with Node.js built-in test runner via `tsx`:

```
npm run test:infra --workspace=apps/api
```

### Results:
- **Suites:** 8 suites
- **Tests:** 58 tests total
- **Passed:** 58 passed
- **Failed:** 0
- **Duration:** ~15.0s

### Key Test Coverage:
1. **Concurrency and lifecycle regression tests (new):**
   - Closing an admin client while an advisory lock callback is active does not end the pool.
   - `closeAdminPostgresPools()` drains active operations before ending the pool.
   - `withAdminAdvisoryLock` releases lease in `finally` when `pool.connect()` fails.
   - `withAdminAdvisoryLock` releases client and lease in `finally` when advisory lock acquisition fails.
   - Stale client handles from an old pool generation do not affect newly created pools.
   - Repeated `.close()` calls on an admin client are idempotent.
   - Multiple simultaneous admin clients maintain the pool until all have closed.
2. **Production TLS bypass rejection:**
   - `SQL_SSL=false` in production rejected.
   - `SQL_SSL_REJECT_UNAUTHORIZED=false` in production rejected.
   - Remote connection string with `?sslmode=disable` in production rejected.
3. **Local connection preservation:**
   - `localhost` and `127.0.0.1` permitted without SSL in development and production.
   - Unix domain socket (`?host=/cloudsql/...`) permitted without SSL for Cloud SQL Auth Proxy.
4. **Client cert/key validation:**
   - Cert without key rejected.
   - Key without cert rejected.
   - Valid cert and key pair successfully loaded into Buffers.
5. **Credential separation:**
   - Production Cloud SQL without admin credentials rejected.
   - Production `SQL_USER === SQL_ADMIN_USER` rejected.
   - Production `DATABASE_URL === ADMIN_DATABASE_URL` rejected.
   - Production distinct runtime and admin credentials accepted.

---

## 5. Build, Typecheck, and Lint Results

1. **TypeScript Typecheck (`npm run typecheck --workspace=apps/api`):**
   - **Result:** Exit code 0 (No type errors).
2. **TypeScript Build (`npm run build --workspace=apps/api`):**
   - **Result:** Exit code 0 (`tsc` succeeded cleanly).
3. **ESLint Verification (`npx eslint` on all modified source and test files):**
   - **Result:** Exit code 0 (No lint errors or warnings).

---

## 6. Infrastructure Verification Notice

> [!IMPORTANT]
> All unit and regression tests executed in this phase use controlled environment variables, isolated subprocesses, and mocked PostgreSQL clients. **Connectivity to live Google Cloud SQL instances cannot and has not been verified by mocked tests.** Live connectivity requires operator deployment with valid GCP Cloud SQL credentials and network access.

---

## 7. Remaining Problems & Unresolved Infrastructure Assumptions

1. **Live Cloud SQL Credentials:**
   The repository does not contain production Cloud SQL credentials (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`). These must be provisioned in the production environment by the DevOps/infrastructure operator.
2. **Cloud SQL Network Path Assumption:**
   - If connecting directly via public or private IP, the operator must provide `SQL_SSL_CA` pointing to the instance CA certificate.
   - If connecting via the Google Cloud SQL Auth Proxy sidecar, the operator must configure `SQL_HOST=127.0.0.1` (or a unix socket) and `SQL_SSL=false`.
3. **Frontend / API Port Conflict (Pre-existing C6):**
   `apps/web/vite.config.ts` binds frontend to port 3000, conflicting with API port 3000.
4. **Legacy SQLite Modules (Pre-existing C1):**
   28 dormant legacy files still reference `apps/api/src/db/index.ts`.
