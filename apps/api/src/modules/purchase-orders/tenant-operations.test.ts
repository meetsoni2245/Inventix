import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, it } from 'node:test';
import * as schema from '../../db/schema';
import type { OrganizationAccessContext } from '../organizations/repository';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { createTenantPurchaseOrderOperations } from './tenant-operations';

const migrationFiles = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
  '0003_tenant_products.sql',
  '0004_tenant_product_sku_index.sql',
  '0005_tenant_suppliers.sql',
  '0006_add_sale_transactions_and_items.sql',
  '0007_add_purchase_order_items_and_po_fields.sql',
];
const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');

describe('tenant purchase order ownership and authorization', () => {
  let sqlite: Database.Database;
  let operations: ReturnType<typeof createTenantPurchaseOrderOperations>;
  let organizationA: OrganizationAccessContext;
  let organizationB: OrganizationAccessContext;
  let supplierA: string;
  let supplierB: string;
  let legacySupplier: string;
  let productA: string;
  let productB: string;
  let legacyProduct: string;
  let managerA: OrganizationAccessContext;
  let staffA: OrganizationAccessContext;

  function applyMigrations(): void {
    for (const filename of migrationFiles) {
      const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
      for (const statement of migration.split('--> statement-breakpoint')) {
        if (statement.trim()) sqlite.exec(statement);
      }
    }
  }

  function createPurchaseOrder(supplierId: string) {
    return operations.create(
      {
        id: randomUUID(),
        organizationId: organizationA.organizationId,
        poNumber: `TEST-${randomUUID()}`,
        supplierId,
        productId: productA,
        quantity: 2,
        unitPriceInCents: 150,
        totalPriceInCents: 300,
        status: 'pending',
      },
      organizationA
    );
  }

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    applyMigrations();
    operations = createTenantPurchaseOrderOperations(
      sqlite,
      drizzle(sqlite, { schema })
    );

    for (const [userId, organizationId] of [
      ['owner-a', 'organization-a'],
      ['owner-b', 'organization-b'],
    ]) {
      sqlite
        .prepare(
          `INSERT INTO users (id, name, email, password_hash, role, is_active)
           VALUES (?, ?, ?, 'test-hash', 'user', 1)`
        )
        .run(userId, userId, `${userId}@example.test`);
      sqlite
        .prepare('INSERT INTO organizations (id, name) VALUES (?, ?)')
        .run(organizationId, organizationId);
      sqlite
        .prepare(
          `INSERT INTO organization_memberships
           (id, organization_id, user_id, role, status)
           VALUES (?, ?, ?, 'Owner', 'active')`
        )
        .run(randomUUID(), organizationId, userId);
    }

    organizationA = {
      organizationId: 'organization-a',
      userId: 'owner-a',
      role: 'Owner',
    };
    organizationB = {
      organizationId: 'organization-b',
      userId: 'owner-b',
      role: 'Owner',
    };
    for (const [userId, role] of [
      ['manager-a', 'Manager'],
      ['staff-a', 'Staff'],
    ] as const) {
      sqlite
        .prepare(
          `INSERT INTO users (id, name, email, password_hash, role, is_active)
           VALUES (?, ?, ?, 'test-hash', 'user', 1)`
        )
        .run(userId, userId, `${userId}@example.test`);
      sqlite
        .prepare(
          `INSERT INTO organization_memberships
           (id, organization_id, user_id, role, status)
           VALUES (?, ?, ?, ?, 'active')`
        )
        .run(randomUUID(), organizationA.organizationId, userId, role);
    }
    managerA = {
      organizationId: organizationA.organizationId,
      userId: 'manager-a',
      role: 'Manager',
    };
    staffA = {
      organizationId: organizationA.organizationId,
      userId: 'staff-a',
      role: 'Staff',
    };
    supplierA = randomUUID();
    supplierB = randomUUID();
    legacySupplier = randomUUID();
    sqlite
      .prepare('INSERT INTO suppliers (id, organization_id, name) VALUES (?, ?, ?)')
      .run(supplierA, organizationA.organizationId, 'Supplier A');
    sqlite
      .prepare('INSERT INTO suppliers (id, organization_id, name) VALUES (?, ?, ?)')
      .run(supplierB, organizationB.organizationId, 'Supplier B');
    sqlite
      .prepare('INSERT INTO suppliers (id, name) VALUES (?, ?)')
      .run(legacySupplier, 'Unassigned supplier');

    productA = randomUUID();
    sqlite
      .prepare(
        `INSERT INTO products
         (id, organization_id, name, sku, unit_price_in_cents)
         VALUES (?, ?, 'Product A', 'A-001', 150)`
      )
      .run(productA, organizationA.organizationId);
    productB = randomUUID();
    sqlite
      .prepare(
        `INSERT INTO products
         (id, organization_id, name, sku, unit_price_in_cents)
         VALUES (?, ?, 'Product B', 'B-001', 150)`
      )
      .run(productB, organizationB.organizationId);
    legacyProduct = randomUUID();
    sqlite
      .prepare(
        `INSERT INTO products
         (id, name, sku, unit_price_in_cents)
         VALUES (?, 'Unassigned product', 'LEGACY-001', 150)`
      )
      .run(legacyProduct);
    sqlite
      .prepare(
        `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
         VALUES (?, ?, 4, 0, 0)`
      )
      .run(randomUUID(), productA);
    sqlite
      .prepare(
        `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
         VALUES (?, ?, 7, 0, 0)`
      )
      .run(randomUUID(), productB);
  });

  afterEach(() => {
    sqlite.close();
  });

  it('accepts a same-organization supplier and preserves valid create and receive behavior', () => {
    const created = createPurchaseOrder(supplierA);
    assert.equal(created.supplierId, supplierA);
    assert.equal(created.status, 'pending');

    const received = operations.receive(created.id, organizationA);
    assert.equal(received.status, 'received');
    assert.equal(
      (
        sqlite
          .prepare('SELECT quantity FROM inventory WHERE product_id = ?')
          .get(productA) as { quantity: number }
      ).quantity,
      6
    );
    assert.equal(
      (
        sqlite
          .prepare('SELECT COUNT(*) AS count FROM stock_events WHERE product_id = ?')
          .get(productA) as { count: number }
      ).count,
      1
    );
  });

  it('rejects cross-organization and unassigned supplier or product references', () => {
    for (const supplierId of [supplierB, legacySupplier]) {
      assert.throws(
        () => createPurchaseOrder(supplierId),
        (error: unknown) =>
          error instanceof NotFoundError && error.statusCode === 404
      );
    }
    for (const productId of [productB, legacyProduct]) {
      assert.throws(
        () =>
          operations.create(
            {
              id: randomUUID(),
              organizationId: organizationA.organizationId,
              poNumber: `TEST-${randomUUID()}`,
              supplierId: supplierA,
              productId,
              quantity: 2,
              unitPriceInCents: 150,
              totalPriceInCents: 300,
            },
            organizationA
          ),
        (error: unknown) =>
          error instanceof NotFoundError && error.statusCode === 404
      );
    }
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS count FROM purchase_orders').get() as { count: number })
        .count,
      0
    );
  });

  it('rejects missing, invalid, and inactive organization contexts', () => {
    const input = {
      id: randomUUID(),
      organizationId: organizationA.organizationId,
      poNumber: `TEST-${randomUUID()}`,
      supplierId: supplierA,
      productId: productA,
      quantity: 1,
      unitPriceInCents: 150,
      totalPriceInCents: 150,
    };
    assert.throws(() => operations.create(input, undefined), NotFoundError);
    assert.throws(
      () =>
        operations.create(input, {
          ...organizationB,
          userId: organizationA.userId,
        }),
      NotFoundError
    );

    sqlite
      .prepare(
        `UPDATE organization_memberships
         SET status = 'removed', ended_at = CURRENT_TIMESTAMP
         WHERE organization_id = ? AND user_id = ?`
      )
      .run(organizationA.organizationId, organizationA.userId);
    assert.throws(() => operations.create(input, organizationA), NotFoundError);
  });

  it('rejects a cross-organization supplier association update without changing the order', () => {
    const created = createPurchaseOrder(supplierA);
    for (const supplierId of [supplierB, legacySupplier]) {
      assert.throws(
        () => operations.update(created.id, { supplierId }, organizationA),
        (error: unknown) =>
          error instanceof NotFoundError && error.statusCode === 404
      );
    }
    assert.equal(
      (
        sqlite
          .prepare('SELECT supplier_id AS supplierId FROM purchase_orders WHERE id = ?')
          .get(created.id) as { supplierId: string }
      ).supplierId,
      supplierA
    );
    for (const productId of [productB, legacyProduct]) {
      assert.throws(
        () => operations.update(created.id, { productId }, organizationA),
        (error: unknown) =>
          error instanceof NotFoundError && error.statusCode === 404
      );
    }
    assert.equal(
      (
        sqlite
          .prepare('SELECT product_id AS productId FROM purchase_orders WHERE id = ?')
          .get(created.id) as { productId: string }
      ).productId,
      productA
    );

    const sameOrganizationUpdate = operations.update(
      created.id,
      {
        supplierId: supplierA,
        quantity: 4,
        totalPriceInCents: 600,
      },
      organizationA
    );
    assert.equal(sameOrganizationUpdate.supplierId, supplierA);
    assert.equal(sameOrganizationUpdate.quantity, 4);
    assert.equal(sameOrganizationUpdate.totalPriceInCents, 600);
  });

  it('does not receive an order owned by another organization or mutate its stock', () => {
    const otherOrganizationOrder = operations.create(
      {
        id: randomUUID(),
        organizationId: organizationA.organizationId,
        poNumber: `TEST-${randomUUID()}`,
        supplierId: supplierB,
        productId: productB,
        quantity: 3,
        unitPriceInCents: 150,
        totalPriceInCents: 450,
      },
      organizationB
    );

    assert.throws(
      () => operations.receive(otherOrganizationOrder.id, organizationA),
      (error: unknown) =>
        error instanceof NotFoundError && error.statusCode === 404
    );
    assert.equal(
      (
        sqlite
          .prepare('SELECT quantity FROM inventory WHERE product_id = ?')
          .get(productB) as { quantity: number }
      ).quantity,
      7
    );
    assert.equal(
      (
        sqlite
          .prepare('SELECT status FROM purchase_orders WHERE id = ?')
          .get(otherOrganizationOrder.id) as { status: string }
      ).status,
      'draft'
    );
    assert.equal(
      (
        sqlite
          .prepare('SELECT COUNT(*) AS count FROM stock_events WHERE product_id = ?')
          .get(productB) as { count: number }
      ).count,
      0
    );

    assert.throws(
      () => operations.remove(otherOrganizationOrder.id, organizationA),
      (error: unknown) =>
        error instanceof NotFoundError && error.statusCode === 404
    );
    assert.equal(
      sqlite
        .prepare('SELECT id FROM purchase_orders WHERE id = ?')
        .get(otherOrganizationOrder.id) !== undefined,
      true
    );
  });

  it('preserves same-organization pending-order deletion', () => {
    const created = createPurchaseOrder(supplierA);
    const deleted = operations.remove(created.id, organizationA);
    assert.equal(deleted.id, created.id);
    assert.equal(
      sqlite.prepare('SELECT id FROM purchase_orders WHERE id = ?').get(created.id),
      undefined
    );
  });

  it('allows Owner and Manager writes while keeping Staff read-only', () => {
    const managerOrder = operations.create(
      {
        id: randomUUID(),
        organizationId: organizationA.organizationId,
        poNumber: `TEST-${randomUUID()}`,
        supplierId: supplierA,
        productId: productA,
        quantity: 1,
        unitPriceInCents: 150,
        totalPriceInCents: 150,
      },
      managerA
    );
    assert.equal(managerOrder.status, 'draft');
    assert.throws(
      () =>
        operations.create(
          {
            id: randomUUID(),
            organizationId: organizationA.organizationId,
            poNumber: `TEST-${randomUUID()}`,
            supplierId: supplierA,
            productId: productA,
            quantity: 1,
            unitPriceInCents: 150,
            totalPriceInCents: 150,
          },
          staffA
        ),
      (error: unknown) => error instanceof ForbiddenError && error.statusCode === 403
    );
    assert.throws(
      () =>
        operations.create(
          {
            id: randomUUID(),
            organizationId: organizationA.organizationId,
            poNumber: `TEST-${randomUUID()}`,
            supplierId: supplierA,
            productId: productA,
            quantity: 1,
            unitPriceInCents: 150,
            totalPriceInCents: 150,
          },
          { ...staffA, role: 'Owner' }
        ),
      (error: unknown) => error instanceof ForbiddenError && error.statusCode === 403
    );
    assert.throws(
      () => operations.receive(managerOrder.id, staffA),
      (error: unknown) => error instanceof ForbiddenError && error.statusCode === 403
    );
    assert.throws(
      () => operations.update(managerOrder.id, { quantity: 2, totalPriceInCents: 300 }, staffA),
      (error: unknown) => error instanceof ForbiddenError && error.statusCode === 403
    );
    assert.throws(
      () => operations.remove(managerOrder.id, staffA),
      (error: unknown) => error instanceof ForbiddenError && error.statusCode === 403
    );
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS count FROM purchase_orders').get() as { count: number })
        .count,
      1
    );
  });

  it('scopes list, detail, supplier and product reads to the active organization', () => {
    const orderA = createPurchaseOrder(supplierA);
    const orderB = operations.create(
      {
        id: randomUUID(),
        organizationId: organizationA.organizationId,
        poNumber: `TEST-${randomUUID()}`,
        supplierId: supplierB,
        productId: productB,
        quantity: 2,
        unitPriceInCents: 150,
        totalPriceInCents: 300,
      },
      organizationB
    );
    assert.deepEqual(operations.findAll(organizationA).map(({ id }) => id), [orderA.id]);
    assert.deepEqual(operations.findAll(organizationB).map(({ id }) => id), [orderB.id]);
    assert.equal(operations.findById(orderB.id, organizationA), undefined);
    assert.deepEqual(
      operations.findBySupplierId(supplierB, organizationA),
      []
    );
    assert.deepEqual(
      operations.findByProductId(productB, organizationA),
      []
    );
    assert.deepEqual(
      operations.findBySupplierId(supplierA, organizationA).map(({ id }) => id),
      [orderA.id]
    );
    assert.deepEqual(
      operations.findByProductId(productA, organizationA).map(({ id }) => id),
      [orderA.id]
    );
    assert.throws(() => operations.findAll(undefined), NotFoundError);
  });

  it('rolls back stock and order status when receiving fails after the stock update', () => {
    const created = createPurchaseOrder(supplierA);
    sqlite.exec(
      `CREATE TRIGGER reject_test_stock_event
       BEFORE INSERT ON stock_events
       BEGIN
         SELECT RAISE(ABORT, 'test stock-event failure');
       END`
    );

    assert.throws(() => operations.receive(created.id, organizationA));
    assert.equal(
      (sqlite.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(productA) as {
        quantity: number;
      }).quantity,
      4
    );
    assert.equal(
      (sqlite.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(created.id) as {
        status: string;
      }).status,
      'pending'
    );
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS count FROM stock_events').get() as { count: number })
        .count,
      0
    );
  });

  it('does not receive an order when its tenant product has no inventory record', () => {
    const created = createPurchaseOrder(supplierA);
    sqlite.prepare('DELETE FROM inventory WHERE product_id = ?').run(productA);

    assert.throws(
      () => operations.receive(created.id, organizationA),
      (error: unknown) =>
        error instanceof NotFoundError && error.statusCode === 404
    );
    assert.equal(
      (
        sqlite
          .prepare('SELECT status FROM purchase_orders WHERE id = ?')
          .get(created.id) as { status: string }
      ).status,
      'pending'
    );
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS count FROM stock_events').get() as { count: number })
        .count,
      0
    );
  });
});
