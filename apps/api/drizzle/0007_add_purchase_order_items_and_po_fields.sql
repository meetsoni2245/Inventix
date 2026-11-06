-- Migration 0007: Add purchase_order_items table, extend purchase_orders with organizationId, poNumber, subtotalInCents, expanded status, and backfill data.
-- SQLite does not allow adding NOT NULL columns directly, so we recreate purchase_orders.
SELECT 1;
--> statement-breakpoint





-- 1. Create new purchase_orders table with the desired schema.
CREATE TABLE purchase_orders_new (
  id TEXT PRIMARY KEY NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  po_number TEXT NOT NULL,
  subtotal_in_cents INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL,
  unit_price_in_cents INTEGER NOT NULL,
  total_price_in_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','partially_received','received','cancelled')),
  ordered_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  expected_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);
--> statement-breakpoint





-- 2. Backfill data from the old purchase_orders table.
INSERT INTO purchase_orders_new (
  id, supplier_id, product_id, organization_id, po_number, subtotal_in_cents,
  quantity, unit_price_in_cents, total_price_in_cents, status,
  ordered_at, expected_at, created_at, updated_at
)
SELECT
  po.id,
  po.supplier_id,
  po.product_id,
  sup.organization_id,
  po.id || '-' || sup.organization_id AS po_number,
  po.total_price_in_cents AS subtotal_in_cents,
  po.quantity,
  po.unit_price_in_cents,
  po.total_price_in_cents,
  po.status,
  po.ordered_at,
  po.expected_at,
  po.created_at,
  po.updated_at
FROM purchase_orders po
JOIN suppliers sup ON sup.id = po.supplier_id
JOIN products prod ON prod.id = po.product_id
WHERE sup.organization_id = prod.organization_id;
--> statement-breakpoint





-- Organization mismatch validation – abort if counts differ
-- Validation: abort if counts differ using a TEMP table with CHECK constraint
CREATE TEMP TABLE validation (valid INTEGER CHECK (valid = 1));
--> statement-breakpoint





INSERT INTO validation (valid)
SELECT CASE WHEN (SELECT COUNT(*) FROM purchase_orders) = (SELECT COUNT(*) FROM purchase_orders_new) THEN 1 ELSE 0 END;
--> statement-breakpoint





DROP TABLE validation;
--> statement-breakpoint





-- 3. Drop old table and rename new.
DROP TABLE purchase_orders;
--> statement-breakpoint





ALTER TABLE purchase_orders_new RENAME TO purchase_orders;
--> statement-breakpoint





-- 4. Recreate indexes and unique constraints.
CREATE INDEX purchase_orders_organization_id_idx ON purchase_orders(organization_id);
--> statement-breakpoint
CREATE UNIQUE INDEX purchase_orders_org_po_number_unique ON purchase_orders(organization_id, po_number);
--> statement-breakpoint





-- 5. Create purchase_order_items table.
CREATE TABLE purchase_order_items (
  id TEXT PRIMARY KEY NOT NULL,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  ordered_quantity INTEGER NOT NULL CHECK (ordered_quantity >= 0),
  received_quantity INTEGER NOT NULL DEFAULT 0 CHECK (received_quantity >= 0 AND received_quantity <= ordered_quantity),
  accepted_quantity INTEGER NOT NULL DEFAULT 0 CHECK (accepted_quantity >= 0),
  rejected_quantity INTEGER NOT NULL DEFAULT 0 CHECK (rejected_quantity >= 0),
  unit_price_in_cents INTEGER NOT NULL CHECK (unit_price_in_cents >= 0),
  total_price_in_cents INTEGER NOT NULL CHECK (total_price_in_cents = ordered_quantity * unit_price_in_cents),
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  CHECK (accepted_quantity + rejected_quantity = received_quantity)
);
--> statement-breakpoint





-- 6. Backfill purchase_order_items from existing purchase_orders (one line per PO).
INSERT INTO purchase_order_items (
  id, purchase_order_id, product_id, ordered_quantity, received_quantity,
  accepted_quantity, rejected_quantity, unit_price_in_cents, total_price_in_cents, created_at, updated_at
)
SELECT
  lower(hex(randomblob(16))) AS id,
  po.id AS purchase_order_id,
  po.product_id,
  po.quantity AS ordered_quantity,
  CASE WHEN po.status = 'received' THEN po.quantity ELSE 0 END AS received_quantity,
  CASE WHEN po.status = 'received' THEN po.quantity ELSE 0 END AS accepted_quantity,
  0 AS rejected_quantity,
  po.unit_price_in_cents,
  po.total_price_in_cents,
  po.created_at,
  po.updated_at
FROM purchase_orders po;
