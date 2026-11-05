# Database Design

## Current implementation status (2026-11-04)

The Drizzle schema in `apps/api/src/db/schema.ts` is authoritative. The database is SQLite in the
current Compose deployment, persisted by mounting `./database` at `/app/database` in the API
container.

### Organization foundation and scoped records

`organizations`, `organization_memberships`, `locations`, and
`organization_audit_events` are implemented. Membership roles are `Owner`, `Manager`, and `Staff`;
membership status is `active` or `removed`. The schema enforces valid role/status values and a
partial unique index for an active `(organization_id, user_id)` membership.

`products` and `suppliers` include nullable `organization_id` references. Product SKU uniqueness
is scoped to `(organization_id, sku)` and barcode uniqueness remains global. Tenant-aware API
repositories scope these records with verified organization context. `inventory`, `sales`,
`stock_events`, `purchase_orders`, `returns`, `forecasts`, and `replenishments` remain connected
through product/supplier foreign keys rather than each carrying an organization column. Their
tenant behavior therefore depends on the owning product/supplier checks in the relevant repository
and service paths; this is not equivalent to a complete database-level same-tenant constraint
model.

### Operational limitations

SQLite foreign keys and migration execution must be validated in the target environment. A volume
mount is persistence, not backup, replication, high availability, or a multi-writer strategy.
The migration and decision documents under `docs/architecture/` and `docs/security/` retain
historical/proposed material; they should not be read as proof that every proposed tenant migration
or database invariant has been deployed.
