PRAGMA foreign_keys = ON;

CREATE TABLE organizations (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL
);

CREATE TABLE locations (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('branch', 'warehouse')),
    PRIMARY KEY (organization_id, id),
    FOREIGN KEY (organization_id) REFERENCES organizations (id)
);

CREATE INDEX locations_organization_idx ON locations (organization_id);

CREATE TABLE products (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    sku TEXT NOT NULL,
    barcode TEXT,
    unit_price_in_cents INTEGER NOT NULL CHECK (unit_price_in_cents >= 0),
    PRIMARY KEY (organization_id, id),
    UNIQUE (organization_id, sku),
    UNIQUE (organization_id, barcode),
    FOREIGN KEY (organization_id) REFERENCES organizations (id)
);

CREATE TABLE suppliers (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    PRIMARY KEY (organization_id, id),
    FOREIGN KEY (organization_id) REFERENCES organizations (id)
);

CREATE TABLE inventory (
    organization_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    opening_quantity INTEGER NOT NULL CHECK (opening_quantity >= 0),
    reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
    reorder_level INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
    PRIMARY KEY (organization_id, location_id, product_id),
    FOREIGN KEY (organization_id, location_id)
        REFERENCES locations (organization_id, id),
    FOREIGN KEY (organization_id, product_id)
        REFERENCES products (organization_id, id),
    CHECK (reserved_quantity <= opening_quantity)
);

CREATE TABLE sales (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_in_cents INTEGER NOT NULL CHECK (unit_price_in_cents >= 0),
    total_price_in_cents INTEGER NOT NULL CHECK (total_price_in_cents >= 0),
    sold_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, id),
    UNIQUE (organization_id, location_id, product_id, id),
    FOREIGN KEY (organization_id, location_id, product_id)
        REFERENCES inventory (organization_id, location_id, product_id),
    CHECK (total_price_in_cents = quantity * unit_price_in_cents)
);

CREATE TABLE purchase_orders (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    destination_location_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received')),
    ordered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, id),
    UNIQUE (organization_id, id, destination_location_id),
    FOREIGN KEY (organization_id, supplier_id)
        REFERENCES suppliers (organization_id, id),
    FOREIGN KEY (organization_id, destination_location_id)
        REFERENCES locations (organization_id, id)
);

CREATE TABLE purchase_order_items (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    purchase_order_id TEXT NOT NULL,
    destination_location_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_in_cents INTEGER NOT NULL CHECK (unit_price_in_cents >= 0),
    PRIMARY KEY (organization_id, id),
    UNIQUE (organization_id, destination_location_id, product_id, id),
    FOREIGN KEY (organization_id, purchase_order_id, destination_location_id)
        REFERENCES purchase_orders (organization_id, id, destination_location_id),
    FOREIGN KEY (organization_id, product_id)
        REFERENCES products (organization_id, id),
    FOREIGN KEY (organization_id, destination_location_id)
        REFERENCES locations (organization_id, id)
);

CREATE TABLE stock_events (
    organization_id TEXT NOT NULL,
    id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('sale', 'purchase_receipt')),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    sale_id TEXT,
    purchase_order_item_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, id),
    FOREIGN KEY (organization_id, location_id, product_id)
        REFERENCES inventory (organization_id, location_id, product_id),
    FOREIGN KEY (organization_id, location_id, product_id, sale_id)
        REFERENCES sales (organization_id, location_id, product_id, id),
    FOREIGN KEY (organization_id, location_id, product_id, purchase_order_item_id)
        REFERENCES purchase_order_items
            (organization_id, destination_location_id, product_id, id),
    CHECK (
        (event_type = 'sale' AND sale_id IS NOT NULL AND purchase_order_item_id IS NULL)
        OR
        (event_type = 'purchase_receipt'
            AND sale_id IS NULL
            AND purchase_order_item_id IS NOT NULL)
    ),
    UNIQUE (organization_id, sale_id),
    UNIQUE (organization_id, purchase_order_item_id)
);

CREATE VIEW inventory_balances AS
SELECT
    inventory.organization_id,
    inventory.location_id,
    inventory.product_id,
    inventory.opening_quantity
        + COALESCE(SUM(
            CASE stock_events.event_type
                WHEN 'sale' THEN -stock_events.quantity
                WHEN 'purchase_receipt' THEN stock_events.quantity
            END
        ), 0) AS quantity,
    inventory.reserved_quantity,
    inventory.reorder_level
FROM inventory
LEFT JOIN stock_events
    ON stock_events.organization_id = inventory.organization_id
    AND stock_events.location_id = inventory.location_id
    AND stock_events.product_id = inventory.product_id
GROUP BY
    inventory.organization_id,
    inventory.location_id,
    inventory.product_id;

CREATE TRIGGER sales_create_stock_event
AFTER INSERT ON sales
BEGIN
    INSERT INTO stock_events (
        organization_id,
        id,
        location_id,
        product_id,
        event_type,
        quantity,
        sale_id
    ) VALUES (
        NEW.organization_id,
        lower(hex(randomblob(16))),
        NEW.location_id,
        NEW.product_id,
        'sale',
        NEW.quantity,
        NEW.id
    );
END;

CREATE TRIGGER stock_events_validate_source
BEFORE INSERT ON stock_events
BEGIN
    SELECT CASE
        WHEN NEW.event_type = 'sale'
            AND NOT EXISTS (
                SELECT 1
                FROM sales
                WHERE organization_id = NEW.organization_id
                    AND id = NEW.sale_id
                    AND location_id = NEW.location_id
                    AND product_id = NEW.product_id
                    AND quantity = NEW.quantity
            )
        THEN RAISE(ABORT, 'sale event must match its source sale')
    END;

    SELECT CASE
        WHEN NEW.event_type = 'purchase_receipt'
            AND NOT EXISTS (
                SELECT 1
                FROM purchase_order_items AS items
                INNER JOIN purchase_orders AS orders
                    ON orders.organization_id = items.organization_id
                    AND orders.id = items.purchase_order_id
                WHERE items.organization_id = NEW.organization_id
                    AND items.id = NEW.purchase_order_item_id
                    AND items.destination_location_id = NEW.location_id
                    AND items.product_id = NEW.product_id
                    AND items.quantity = NEW.quantity
                    AND orders.status = 'received'
            )
        THEN RAISE(ABORT, 'receipt event must match a received purchase order item')
    END;

    SELECT CASE
        WHEN NEW.event_type = 'sale'
            AND NOT EXISTS (
                SELECT 1
                FROM inventory_balances AS balances
                WHERE balances.organization_id = NEW.organization_id
                    AND balances.location_id = NEW.location_id
                    AND balances.product_id = NEW.product_id
                    AND balances.quantity - balances.reserved_quantity >= NEW.quantity
            )
        THEN RAISE(ABORT, 'sale would make available inventory negative')
    END;
END;

CREATE TRIGGER purchase_orders_start_pending
BEFORE INSERT ON purchase_orders
WHEN NEW.status != 'pending'
BEGIN
    SELECT RAISE(ABORT, 'purchase orders must start pending');
END;

CREATE TRIGGER purchase_orders_receive_once
BEFORE UPDATE OF status ON purchase_orders
WHEN OLD.status != NEW.status
    AND NOT (OLD.status = 'pending' AND NEW.status = 'received')
BEGIN
    SELECT RAISE(ABORT, 'unsupported purchase order status transition');
END;

CREATE TRIGGER purchase_orders_receive_requires_items
BEFORE UPDATE OF status ON purchase_orders
WHEN OLD.status = 'pending'
    AND NEW.status = 'received'
    AND NOT EXISTS (
        SELECT 1
        FROM purchase_order_items
        WHERE organization_id = OLD.organization_id
            AND purchase_order_id = OLD.id
    )
BEGIN
    SELECT RAISE(ABORT, 'purchase order requires at least one item');
END;

CREATE TRIGGER purchase_orders_receive_items
AFTER UPDATE OF status ON purchase_orders
WHEN OLD.status = 'pending' AND NEW.status = 'received'
BEGIN
    INSERT INTO inventory (
        organization_id,
        location_id,
        product_id,
        opening_quantity
    )
    SELECT
        items.organization_id,
        items.destination_location_id,
        items.product_id,
        0
    FROM purchase_order_items AS items
    LEFT JOIN inventory
        ON inventory.organization_id = items.organization_id
        AND inventory.location_id = items.destination_location_id
        AND inventory.product_id = items.product_id
    WHERE items.organization_id = NEW.organization_id
        AND items.purchase_order_id = NEW.id
        AND inventory.product_id IS NULL;

    INSERT INTO stock_events (
        organization_id,
        id,
        location_id,
        product_id,
        event_type,
        quantity,
        purchase_order_item_id
    )
    SELECT
        items.organization_id,
        lower(hex(randomblob(16))),
        items.destination_location_id,
        items.product_id,
        'purchase_receipt',
        items.quantity,
        items.id
    FROM purchase_order_items AS items
    WHERE items.organization_id = NEW.organization_id
        AND items.purchase_order_id = NEW.id;
END;

CREATE TRIGGER purchase_orders_immutable_after_receipt_update
BEFORE UPDATE ON purchase_orders
WHEN OLD.status = 'received'
BEGIN
    SELECT RAISE(ABORT, 'received purchase orders are immutable');
END;

CREATE TRIGGER purchase_orders_immutable_after_receipt_delete
BEFORE DELETE ON purchase_orders
WHEN OLD.status = 'received'
BEGIN
    SELECT RAISE(ABORT, 'received purchase orders are immutable');
END;

CREATE TRIGGER purchase_order_items_require_pending_order
BEFORE INSERT ON purchase_order_items
WHEN NOT EXISTS (
    SELECT 1
    FROM purchase_orders
    WHERE organization_id = NEW.organization_id
        AND id = NEW.purchase_order_id
        AND status = 'pending'
)
BEGIN
    SELECT RAISE(ABORT, 'items can only be added to a pending purchase order');
END;

CREATE TRIGGER purchase_order_items_immutable_after_receipt_update
BEFORE UPDATE ON purchase_order_items
WHEN EXISTS (
    SELECT 1
    FROM purchase_orders
    WHERE organization_id = OLD.organization_id
        AND id = OLD.purchase_order_id
        AND status = 'received'
)
BEGIN
    SELECT RAISE(ABORT, 'received purchase order items are immutable');
END;

CREATE TRIGGER purchase_order_items_immutable_after_receipt_delete
BEFORE DELETE ON purchase_order_items
WHEN EXISTS (
    SELECT 1
    FROM purchase_orders
    WHERE organization_id = OLD.organization_id
        AND id = OLD.purchase_order_id
        AND status = 'received'
)
BEGIN
    SELECT RAISE(ABORT, 'received purchase order items are immutable');
END;

CREATE TRIGGER inventory_opening_balance_immutable_update
BEFORE UPDATE ON inventory
BEGIN
    SELECT RAISE(ABORT, 'opening inventory balances are immutable');
END;

CREATE TRIGGER inventory_opening_balance_immutable_delete
BEFORE DELETE ON inventory
BEGIN
    SELECT RAISE(ABORT, 'opening inventory balances are immutable');
END;

CREATE TRIGGER sales_immutable_update
BEFORE UPDATE ON sales
BEGIN
    SELECT RAISE(ABORT, 'sales are immutable in this prototype');
END;

CREATE TRIGGER sales_immutable_delete
BEFORE DELETE ON sales
BEGIN
    SELECT RAISE(ABORT, 'sales are immutable in this prototype');
END;

CREATE TRIGGER stock_events_immutable_update
BEFORE UPDATE ON stock_events
BEGIN
    SELECT RAISE(ABORT, 'stock events are immutable');
END;

CREATE TRIGGER stock_events_immutable_delete
BEFORE DELETE ON stock_events
BEGIN
    SELECT RAISE(ABORT, 'stock events are immutable');
END;
