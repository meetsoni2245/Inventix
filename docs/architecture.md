# Architecture Documentation

## Current implementation status (2026-11-17)

Inventix is a monorepo with a React/Vite web application, an Express API, and a FastAPI AI service.
In Docker Compose, only `web` publishes a host port. Nginx proxies `/api/` and `/health` to the API;
the API and AI service are attached to the Compose `internal-net` without host `ports` mappings.
This is a deployment topology, not a replacement for service authentication or network policy.

The API runtime uses PostgreSQL 16 through Drizzle ORM. Its authoritative schema is
`apps/api/src/db/schema.pg.ts`; PostgreSQL migrations live in `apps/api/drizzle/pg/`. The API takes
an advisory lock and applies migrations before listening. SQLite modules and `better-sqlite3`
remain for legacy scripts, import work, and SQLite-backed tests only. The API requires a
PostgreSQL `DATABASE_URL` and does not load SQLite as a runtime fallback.

The web-to-API boundary uses bearer JWTs. Organization context is selected by the request header,
but the Express API verifies the caller's active organization membership before assigning the
trusted organization context to the request. PostgreSQL tenant-aware keys and foreign-key
constraints provide relational consistency alongside application authorization. PostgreSQL RLS
is not enabled and must not be claimed as an existing control.

The API prepares AI payloads from its PostgreSQL data-access layer and calls FastAPI with a
short-lived service JWT and the organization identifier. FastAPI verifies the token signature,
issuer, audience, lifetime, and exact match between the signed organization claim and the
organization header. The AI service has no direct database access. AI request budgets, concurrency
slots, and timeout cancellation are per-process safeguards, not a distributed job, queue, cache,
or quota system.

## Test boundaries

The normal API test command continues to run the existing SQLite-oriented unit/integration suite.
The separate PostgreSQL integration command applies the checked-in migrations to the dedicated
`inventix_test` database and exercises the real PostgreSQL sales service, including tenant-scoped product access and checkout idempotency. Its connection guard
requires the restricted `inventix_test_user` role and does not fall back to `DATABASE_URL`. Mocked
PostgreSQL route tests remain unit tests; they are not counted as database integration coverage.
