"""Synthetic-only tests for tenant-aware SQLite relationships and ledger rules."""

import sqlite3
import unittest

from prototype import create_database, transaction


class TenancySchemaPrototypeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.database = create_database()
        self.database.execute(
            "INSERT INTO organizations (id, name) VALUES ('org-a', 'Synthetic A'), ('org-b', 'Synthetic B')"
        )
        self.database.executemany(
            "INSERT INTO locations (organization_id, id, name, kind) VALUES (?, ?, ?, ?)",
            [
                ("org-a", "a-main", "A Main", "branch"),
                ("org-a", "a-warehouse", "A Warehouse", "warehouse"),
                ("org-b", "b-main", "B Main", "branch"),
            ],
        )
        self.database.executemany(
            """INSERT INTO products
               (organization_id, id, name, sku, barcode, unit_price_in_cents)
               VALUES (?, ?, ?, ?, ?, ?)""",
            [
                ("org-a", "a-product", "A Product", "SKU-1", None, 100),
                ("org-a", "a-product-2", "A Product 2", "SKU-2", "BAR-1", 200),
                ("org-b", "b-product", "B Product", "SKU-1", None, 300),
            ],
        )
        self.database.executemany(
            "INSERT INTO suppliers (organization_id, id, name) VALUES (?, ?, ?)",
            [
                ("org-a", "a-supplier", "A Supplier"),
                ("org-b", "b-supplier", "B Supplier"),
            ],
        )
        self.database.executemany(
            """INSERT INTO inventory
               (organization_id, location_id, product_id, opening_quantity)
               VALUES (?, ?, ?, ?)""",
            [
                ("org-a", "a-main", "a-product", 10),
                ("org-a", "a-warehouse", "a-product", 50),
                ("org-a", "a-main", "a-product-2", 30),
                ("org-b", "b-main", "b-product", 20),
            ],
        )
        self.database.commit()

    def tearDown(self) -> None:
        self.database.close()

    def assert_integrity_error(self, statement: str, parameters: tuple = ()) -> None:
        with self.assertRaises(sqlite3.IntegrityError):
            self.database.execute(statement, parameters)

    def balance(self, organization_id: str, location_id: str, product_id: str) -> int:
        row = self.database.execute(
            """SELECT quantity FROM inventory_balances
               WHERE organization_id = ? AND location_id = ? AND product_id = ?""",
            (organization_id, location_id, product_id),
        ).fetchone()
        self.assertIsNotNone(row)
        return row["quantity"]

    def test_positive_same_tenant_entities_and_multiple_location_balances(self) -> None:
        self.assertEqual(self.database.execute("PRAGMA foreign_keys").fetchone()[0], 1)
        self.assertEqual(self.balance("org-a", "a-main", "a-product"), 10)
        self.assertEqual(self.balance("org-a", "a-warehouse", "a-product"), 50)
        self.assertEqual(self.balance("org-b", "b-main", "b-product"), 20)

        self.database.execute(
            """INSERT INTO sales
               (organization_id, id, location_id, product_id, quantity,
                unit_price_in_cents, total_price_in_cents)
               VALUES ('org-a', 'sale-1', 'a-main', 'a-product', 3, 100, 300)"""
        )
        self.assertEqual(self.balance("org-a", "a-main", "a-product"), 7)
        self.assertEqual(self.balance("org-a", "a-warehouse", "a-product"), 50)
        event = self.database.execute(
            "SELECT event_type, quantity, sale_id FROM stock_events WHERE organization_id = 'org-a'"
        ).fetchone()
        self.assertEqual(tuple(event), ("sale", 3, "sale-1"))

    def test_same_sku_is_allowed_across_organizations_but_not_within_one(self) -> None:
        products = self.database.execute(
            "SELECT organization_id, sku FROM products WHERE id IN ('a-product', 'b-product') ORDER BY organization_id"
        ).fetchall()
        self.assertEqual([tuple(row) for row in products], [("org-a", "SKU-1"), ("org-b", "SKU-1")])
        self.assert_integrity_error(
            """INSERT INTO products (organization_id, id, name, sku, unit_price_in_cents)
               VALUES ('org-a', 'duplicate-sku', 'Duplicate', 'SKU-1', 10)"""
        )

    def test_barcode_is_tenant_unique_and_multiple_nulls_are_allowed(self) -> None:
        self.database.execute(
            """INSERT INTO products (organization_id, id, name, sku, unit_price_in_cents)
               VALUES ('org-a', 'null-barcode-2', 'No barcode', 'SKU-3', 0)"""
        )
        self.assert_integrity_error(
            """INSERT INTO products
               (organization_id, id, name, sku, barcode, unit_price_in_cents)
               VALUES ('org-a', 'duplicate-barcode', 'Duplicate', 'SKU-4', 'BAR-1', 0)"""
        )
        self.database.execute(
            """INSERT INTO products
               (organization_id, id, name, sku, barcode, unit_price_in_cents)
               VALUES ('org-b', 'b-barcode', 'B barcode', 'SKU-2', 'BAR-1', 0)"""
        )

    def test_inventory_requires_same_tenant_product_and_location(self) -> None:
        statements = [
            (
                """INSERT INTO inventory
                   (organization_id, location_id, product_id, opening_quantity)
                   VALUES ('org-a', 'a-main', 'b-product', 1)"""
            ),
            (
                """INSERT INTO inventory
                   (organization_id, location_id, product_id, opening_quantity)
                   VALUES ('org-a', 'b-main', 'a-product', 1)"""
            ),
        ]
        for statement in statements:
            with self.subTest(statement=statement):
                self.assert_integrity_error(statement)

        self.assert_integrity_error(
            """INSERT INTO inventory
               (organization_id, location_id, product_id, opening_quantity)
               VALUES ('org-a', 'a-main', 'a-product', 1)"""
        )

    def test_tenant_scope_is_required_and_invalid_references_are_rejected(self) -> None:
        self.assert_integrity_error(
            """INSERT INTO products (id, name, sku, unit_price_in_cents)
               VALUES ('no-org-product', 'Missing org', 'NO-ORG', 0)"""
        )
        self.assert_integrity_error(
            """INSERT INTO products
               (organization_id, id, name, sku, unit_price_in_cents)
               VALUES ('missing-org', 'orphan', 'Orphan', 'ORPHAN', 0)"""
        )

    def test_purchase_order_header_and_items_cannot_mix_tenants(self) -> None:
        self.assert_integrity_error(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'foreign-supplier', 'b-supplier', 'a-main')"""
        )
        self.assert_integrity_error(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'foreign-location', 'a-supplier', 'b-main')"""
        )

        self.database.execute(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'order-a', 'a-supplier', 'a-main')"""
        )
        self.assert_integrity_error(
            """INSERT INTO purchase_order_items
               (organization_id, id, purchase_order_id, destination_location_id,
                product_id, quantity, unit_price_in_cents)
               VALUES ('org-a', 'item-foreign-product', 'order-a', 'a-main',
                       'b-product', 2, 50)"""
        )
        self.assert_integrity_error(
            """INSERT INTO purchase_order_items
               (organization_id, id, purchase_order_id, destination_location_id,
                product_id, quantity, unit_price_in_cents)
               VALUES ('org-b', 'item-foreign-order', 'order-a', 'b-main',
                       'b-product', 2, 50)"""
        )

    def test_valid_purchase_receipt_adds_inventory_and_is_idempotently_blocked(self) -> None:
        self.database.execute(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'order-a', 'a-supplier', 'a-main')"""
        )
        self.database.execute(
            """INSERT INTO purchase_order_items
               (organization_id, id, purchase_order_id, destination_location_id,
                product_id, quantity, unit_price_in_cents)
               VALUES ('org-a', 'item-a', 'order-a', 'a-main', 'a-product', 4, 75)"""
        )
        self.database.execute(
            "UPDATE purchase_orders SET status = 'received' WHERE organization_id = 'org-a' AND id = 'order-a'"
        )
        self.assertEqual(self.balance("org-a", "a-main", "a-product"), 14)
        event = self.database.execute(
            "SELECT event_type, quantity, purchase_order_item_id FROM stock_events WHERE purchase_order_item_id = 'item-a'"
        ).fetchone()
        self.assertEqual(tuple(event), ("purchase_receipt", 4, "item-a"))

        with self.assertRaises(sqlite3.IntegrityError):
            self.database.execute(
                "UPDATE purchase_orders SET status = 'pending' WHERE organization_id = 'org-a' AND id = 'order-a'"
            )
        self.assertEqual(self.balance("org-a", "a-main", "a-product"), 14)

    def test_purchase_receipt_can_initialize_a_valid_new_inventory_scope(self) -> None:
        self.database.execute(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'new-scope-order', 'a-supplier', 'a-warehouse')"""
        )
        self.database.execute(
            """INSERT INTO purchase_order_items
               (organization_id, id, purchase_order_id, destination_location_id,
                product_id, quantity, unit_price_in_cents)
               VALUES ('org-a', 'new-scope-item', 'new-scope-order', 'a-warehouse',
                       'a-product-2', 6, 25)"""
        )
        self.database.execute(
            """UPDATE purchase_orders SET status = 'received'
               WHERE organization_id = 'org-a' AND id = 'new-scope-order'"""
        )

        self.assertEqual(self.balance("org-a", "a-warehouse", "a-product-2"), 6)

    def test_sales_and_stock_events_reject_cross_tenant_relationships(self) -> None:
        self.assert_integrity_error(
            """INSERT INTO sales
               (organization_id, id, location_id, product_id, quantity,
                unit_price_in_cents, total_price_in_cents)
               VALUES ('org-a', 'foreign-product-sale', 'a-main', 'b-product', 1, 1, 1)"""
        )
        self.assert_integrity_error(
            """INSERT INTO sales
               (organization_id, id, location_id, product_id, quantity,
                unit_price_in_cents, total_price_in_cents)
               VALUES ('org-a', 'foreign-location-sale', 'b-main', 'a-product', 1, 1, 1)"""
        )
        self.assert_integrity_error(
            """INSERT INTO stock_events
               (organization_id, id, location_id, product_id, event_type, quantity, sale_id)
               VALUES ('org-a', 'forged-event', 'a-main', 'b-product', 'sale', 1, 'b-sale')"""
        )

    def test_negative_values_and_invalid_sale_transitions_are_rejected(self) -> None:
        self.assert_integrity_error(
            """INSERT INTO inventory
               (organization_id, location_id, product_id, opening_quantity)
               VALUES ('org-a', 'a-main', 'a-product-2', -1)"""
        )
        self.assert_integrity_error(
            """INSERT INTO inventory
               (organization_id, location_id, product_id, opening_quantity, reserved_quantity)
               VALUES ('org-a', 'a-warehouse', 'a-product-2', 1, 2)"""
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.database.execute(
                """INSERT INTO sales
                   (organization_id, id, location_id, product_id, quantity,
                    unit_price_in_cents, total_price_in_cents)
                   VALUES ('org-a', 'oversell', 'a-main', 'a-product', 11, 100, 1100)"""
            )
        self.assertEqual(self.balance("org-a", "a-main", "a-product"), 10)
        self.assertIsNone(
            self.database.execute(
                "SELECT id FROM sales WHERE organization_id = 'org-a' AND id = 'oversell'"
            ).fetchone()
        )
        self.assert_integrity_error(
            """UPDATE inventory SET opening_quantity = 100
               WHERE organization_id = 'org-a' AND location_id = 'a-main'
                 AND product_id = 'a-product'"""
        )

    def test_receipt_trigger_failure_rolls_back_status_events_and_all_balances(self) -> None:
        self.database.execute(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'order-rollback', 'a-supplier', 'a-main')"""
        )
        self.database.executemany(
            """INSERT INTO purchase_order_items
               (organization_id, id, purchase_order_id, destination_location_id,
                product_id, quantity, unit_price_in_cents)
               VALUES ('org-a', ?, 'order-rollback', 'a-main', ?, 5, 20)""",
            [("item-ok", "a-product"), ("item-blocked", "a-product-2")],
        )
        self.database.execute(
            """CREATE TRIGGER reject_one_synthetic_receipt
               BEFORE INSERT ON stock_events
               WHEN NEW.purchase_order_item_id = 'item-blocked'
               BEGIN
                   SELECT RAISE(ABORT, 'synthetic receipt failure');
               END"""
        )
        self.database.commit()

        with self.assertRaisesRegex(sqlite3.IntegrityError, "synthetic receipt failure"):
            with transaction(self.database):
                self.database.execute(
                    """UPDATE purchase_orders SET status = 'received'
                       WHERE organization_id = 'org-a' AND id = 'order-rollback'"""
                )

        order = self.database.execute(
            "SELECT status FROM purchase_orders WHERE organization_id = 'org-a' AND id = 'order-rollback'"
        ).fetchone()
        self.assertEqual(order["status"], "pending")
        self.assertEqual(self.balance("org-a", "a-main", "a-product"), 10)
        self.assertEqual(self.balance("org-a", "a-main", "a-product-2"), 30)
        self.assertEqual(
            self.database.execute(
                """SELECT COUNT(*) AS count FROM stock_events
                   WHERE organization_id = 'org-a' AND purchase_order_item_id IS NOT NULL"""
            ).fetchone()["count"],
            0,
        )

    def test_direct_sql_enforces_relations_but_cannot_authorize_a_caller(self) -> None:
        self.assert_integrity_error(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'direct-cross-tenant', 'b-supplier', 'a-main')"""
        )

        # A direct DB writer can select a fully consistent Org B scope; schema
        # constraints cannot establish that the caller is authorized for Org B.
        self.database.execute(
            """INSERT INTO sales
               (organization_id, id, location_id, product_id, quantity,
                unit_price_in_cents, total_price_in_cents)
               VALUES ('org-b', 'forged-scope-sale', 'b-main', 'b-product', 1, 300, 300)"""
        )
        self.assertEqual(self.balance("org-b", "b-main", "b-product"), 19)

    def test_receipt_requires_items_and_cannot_mutate_received_items(self) -> None:
        self.database.execute(
            """INSERT INTO purchase_orders
               (organization_id, id, supplier_id, destination_location_id)
               VALUES ('org-a', 'empty-order', 'a-supplier', 'a-main')"""
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "requires at least one item"):
            self.database.execute(
                "UPDATE purchase_orders SET status = 'received' WHERE organization_id = 'org-a' AND id = 'empty-order'"
            )
        self.assertEqual(
            self.database.execute(
                "SELECT status FROM purchase_orders WHERE organization_id = 'org-a' AND id = 'empty-order'"
            ).fetchone()["status"],
            "pending",
        )

        self.database.execute(
            """INSERT INTO purchase_order_items
               (organization_id, id, purchase_order_id, destination_location_id,
                product_id, quantity, unit_price_in_cents)
               VALUES ('org-a', 'empty-order-item', 'empty-order', 'a-main', 'a-product', 1, 1)"""
        )
        self.database.execute(
            "UPDATE purchase_orders SET status = 'received' WHERE organization_id = 'org-a' AND id = 'empty-order'"
        )
        self.assert_integrity_error(
            """UPDATE purchase_order_items SET quantity = 5
               WHERE organization_id = 'org-a' AND id = 'empty-order-item'"""
        )
        self.assert_integrity_error(
            """UPDATE purchase_orders SET supplier_id = 'a-supplier'
               WHERE organization_id = 'org-a' AND id = 'empty-order'"""
        )


if __name__ == "__main__":
    unittest.main()
