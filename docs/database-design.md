# Database Design

## Current implementation status (2026-11-17)

The API runtime uses PostgreSQL 16 with Drizzle ORM. The authoritative runtime schema is
`apps/api/src/db/schema.pg.ts`, and the checked-in PostgreSQL migrations are in
`apps/api/drizzle/pg/`. API startup obtains a PostgreSQL advisory lock, applies pending migrations,
provisions the optional first-run administrator, and only then starts listening.

The separate SQLite schema in `apps/api/src/db/schema.ts` remains for legacy scripts, import work,
and the existing SQLite-backed test suite. It is not the API runtime schema. The API requires a
PostgreSQL `DATABASE_URL` and does not silently fall back to SQLite.

## Organization foundation and tenant-scoped records

The PostgreSQL schema contains 19 tables: `users`, `organizations`,
`organization_memberships`, `locations`, `organization_audit_events`, `products`, `inventory`,
`suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_order_receipts`,
`purchase_order_receipt_items`, `sale_transactions`, `sale_items`, `sale_idempotency_keys`,
`returns`, `stock_events`, `forecasts`, and `replenishments`.

Organization membership roles are `Owner`, `Manager`, and `Staff`; membership status is `active`
or `removed`. The schema constrains valid role/status values and enforces one active membership
for each `(organization_id, user_id)` pair.

Business records carry an `organization_id`. Product SKU and barcode uniqueness are scoped to an
organization. Inventory references products through the composite `(organization_id, product_id)`
key, and location references use the same organization scope. Sales line items, stock events,
returns, forecasts, and replenishments also use organization-scoped product relationships. Sale
idempotency keys are unique within an organization and link back to the corresponding sale
transaction.

These relational constraints complement application authorization. The PostgreSQL schema does
not enable row-level security (RLS); tenant isolation must not be described as database-native RLS.

## PostgreSQL testing

The normal API test command continues to run the existing SQLite-oriented unit/integration suite.
Real PostgreSQL integration tests are separate and use the dedicated `inventix_test` database and
restricted `inventix_test_user` role. See
[`docs/testing/postgres-integration-tests.md`](testing/postgres-integration-tests.md) for setup
and execution instructions. The PostgreSQL test guard does not fall back to the application
`DATABASE_URL`.

## Legacy data and operational limitations

SQLite database files and import utilities are retained. Do not delete or overwrite them as part
of PostgreSQL test setup. A production data migration requires its own verified backup, mapping,
cutover, reconciliation, and recovery procedure; the existence of PostgreSQL migrations alone does
not prove that every legacy SQLite record has been imported.

The migration and decision documents under `docs/architecture/` and `docs/security/` retain
historical/proposed material. Read them as design and governance context, not as proof that every
proposal in those documents is deployed in the current PostgreSQL schema.
