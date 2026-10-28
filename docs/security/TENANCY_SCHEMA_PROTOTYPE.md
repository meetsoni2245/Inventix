# Synthetic tenancy schema prototype

**Status:** Isolated design-validation prototype; not production schema, migration, authorization, or approval for real-data changes.

## Purpose and safety boundary

This prototype tests relational constraints for the approved design defaults: organization-owned operational products and suppliers; inventory scoped to organization, location, and product; and tenant-scoped purchasing. It is deliberately separate from the Drizzle schema and production database paths.

`prototype/tenancy-schema/prototype.py` creates SQLite connections only with the literal `:memory:` database name, enables and verifies `PRAGMA foreign_keys`, loads the adjacent standalone SQL schema, and closes each test connection in teardown. The prototype imports no API or production database modules. Tests use only synthetic organizations, products, suppliers, locations, sales, and purchase orders.

## Entity ownership and relationship diagram

```mermaid
erDiagram
    ORGANIZATIONS ||--o{ LOCATIONS : owns
    ORGANIZATIONS ||--o{ PRODUCTS : owns
    ORGANIZATIONS ||--o{ SUPPLIERS : owns
    LOCATIONS ||--o{ INVENTORY : contains
    PRODUCTS ||--o{ INVENTORY : stocked_as
    INVENTORY ||--o{ SALES : scope_for
    INVENTORY ||--o{ STOCK_EVENTS : scope_for
    SUPPLIERS ||--o{ PURCHASE_ORDERS : supplies
    LOCATIONS ||--o{ PURCHASE_ORDERS : receives_at
    PURCHASE_ORDERS ||--|{ PURCHASE_ORDER_ITEMS : contains
    PRODUCTS ||--o{ PURCHASE_ORDER_ITEMS : ordered
    PURCHASE_ORDER_ITEMS ||--o| STOCK_EVENTS : receipt_source
    SALES ||--o| STOCK_EVENTS : sale_source
```

All tenant-owned rows carry a required `organization_id`. Composite primary/unique keys expose `(organization_id, id)` identities to foreign keys. Inventory uses `(organization_id, location_id, product_id)` as its primary key, enabling independent balances for a product in multiple locations in one organization. Composite references require matching organization IDs for location, product, supplier, purchase-order header, and item references.

## Keys, indexes, and uniqueness semantics

- Product SKU is unique within an organization, not globally. The same SKU can be used by separate organizations.
- Barcode is unique within an organization. SQLite permits multiple `NULL` values in a unique index, so products without a barcode do not conflict. Empty strings are non-NULL values and therefore conflict within an organization; callers would need an explicit normalization rule before persistence.
- Suppliers are organization-owned; no cross-organization shared directory or global supplier identity is represented.
- The inventory key permits one balance per organization/location/product tuple and rejects duplicates.
- Purchase-order item and stock-event composite keys preserve tenant scope through source references.
- SQL foreign-key enforcement is enabled and verified on each in-memory connection; the schema also asserts relationships with `NOT NULL`, `CHECK`, composite `FOREIGN KEY`, uniqueness, and triggers.

## Quantity and transaction assumptions

The prototype treats `inventory.opening_quantity` as the synthetic opening balance and prevents later updates/deletes of opening balances. `inventory_balances` derives current quantity from immutable stock events: sale events subtract; purchase-receipt events add. A sale insert creates its matching stock event in a trigger; a sale that would make available stock negative is rejected. A purchase order may start pending and transition once to received only if it has items. Each item references an organization-owned product and destination location; if no balance exists at that scope, receipt creates a zero opening balance before recording the receipt event. Receipt events are linked to the exact order item, location, product, and organization. Received orders and their lines are immutable. Trigger failures roll back the status transition, any new balances, and all resulting ledger rows as one SQLite statement/transaction.

These are narrow prototype rules, not final retail policy. In particular, no stock transfers, manual adjustments, returns, reservations workflow, partial receipts, cancellation, sale void/refund, tax, or price-history policy is modeled. In production, opening balances need an approved, audited source; corrections need explicit adjustment/movement documents. Purchase receipts need approved source-document, idempotency, and partial-receipt rules. Sales need transaction/receipt identity, actor/location rules, immutable financial snapshots, and a defined void/refund relationship. Stock transfers need source and destination locations, in-transit state, and paired/idempotent movement records. These relationships and state transitions are necessary to keep inventory accounting explainable and consistent.

## Validation coverage

`prototype/tenancy-schema/test_schema.py` uses direct SQL to validate:

- Same-tenant fixtures, repeated SKU across organizations, and separate balances for two locations.
- Rejection of duplicate same-organization SKU/barcode, duplicate inventory tuple, missing organization, invalid foreign keys, cross-tenant product/location inventory, supplier/order, order/item, sales, and stock-event relations.
- Positive sale and purchase-receipt flows, ledger-linked events, nonnegative available stock, and source-document matching.
- Rejection of negative quantities, overselling, invalid receipt transitions, empty order receipt, and edits after receipt.
- Atomic rollback after a simulated receipt-trigger failure, including order status, events, and balances.
- Direct SQL relation enforcement. A deliberate positive case shows that a database writer can still submit a fully consistent Org B identifier set; relational constraints do **not** authenticate or authorize the caller.

## Authorization requirements outside the schema

Before production service/repository integration, every request must establish authenticated identity and active account eligibility, resolve an active organization and active membership server-side, derive the organization context from that validated state, and apply endpoint-level permission checks. Client-supplied organization, location, product, supplier, or role values are selectors only; the server must bind ownership to its validated context and validate related entities in that scope. Reads, writes, list/search operations, and derived outputs must all be tenant-scoped. Multi-row changes require transaction boundaries that include scope validation and effects. Security-sensitive actions require an approved audit policy and implementation. Schema constraints provide relational integrity, not these authorization guarantees.

## Limitations, rejected approaches, and unresolved decisions

- This prototype does not change production schema, migrations, Drizzle metadata, routes, repositories, authorization, or FastAPI behavior. It does not provide a production migration or backfill.
- No historical rows were read or assigned. Historical ownership remains unknown; no global role, membership, current product relationship, or assumed default is accepted as ownership evidence.
- Shared product catalogs are intentionally absent. No cross-tenant product sharing or global barcode semantics are inferred.
- Supplier sharing is intentionally absent; suppliers are tenant-owned per the provided approved default.
- Returns, transfers, source/destination movement rules, location grants/hierarchy, partial receiving, and inventory adjustment policy remain unresolved and are not silently decided here.
- Composite foreign keys enforce same-tenant references only when SQLite foreign keys are enabled on every connection. The production migration/runtime path must verify and enforce this invariant for every connection.
- Constraint prototypes cannot establish data quality, applied migration state, acceptable production downtime, backup/restore, performance, locking, or deployment topology.
- It is unsafe to solve legacy ownership by assigning all rows to one organization or by inferring ownership through present-day product/supplier relationships without authoritative temporal evidence.

## Required before a real migration

1. Approve remaining business semantics and source-document workflows, including locations, inventory adjustments/transfers, returns, partial receipts, and any shared-catalog decision.
2. Establish an authoritative, privacy-approved record-level ownership evidence process, reviewers, provenance, dispute handling, and quarantine/exclusion behavior. Unverified records must remain unassigned and inaccessible to tenant routes.
3. Design a production Drizzle schema/migration independently, including compatible composite unique/FK constraints, migration ordering, backfill gates, index changes, and validation/rollback.
4. Prove SQLite foreign-key enforcement across every production, test, CLI, and worker connection; verify database path and migration state under a separately approved procedure.
5. Rehearse the migration and recovery on a disposable synthetic database. Obtain separate change authorization before any real database access or mutation.

## Required before business APIs can reopen

- Server-derived organization context backed by active identity, account, organization, and membership checks.
- Explicit endpoint permission policy; global roles must not confer tenant authority.
- Tenant-scoped repository predicates for every read and mutation, with composite relationship validation for referenced product, supplier, location, order, and source records.
- Transactional authorization checks and side effects for sale, receipt, stock movement, and return workflows, with idempotency and audit behavior.
- Route-level integration tests with synthetic multi-tenant fixtures, including ID substitution, forged tenant selectors, related-resource mismatches, disabled/removed membership, suspended organization, and unauthorized mutation non-execution.
- Approved legacy ownership mapping or explicit exclusion/quarantine rules; no route may expose unassigned records.
- A separate review and approval of AI input/output scope and FastAPI reachability/authentication. This prototype does not alter either service boundary.

## Safe test command

From the repository root, using the existing AI-service Python environment:

```powershell
Push-Location prototype\tenancy-schema
..\..\apps\ai-service\.venv\Scripts\python.exe -m unittest -v test_schema
$result = $LASTEXITCODE
Pop-Location
exit $result
```

This command creates only in-memory SQLite databases. It does not import application code or read a configured database path.
