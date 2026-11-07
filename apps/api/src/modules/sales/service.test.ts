import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { IncomingHttpHeaders } from 'node:http';
import type { Response } from 'express';
import { before, describe, it } from 'node:test';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { createRequireOrganizationContext } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/repository';
import { NotFoundError } from '../../utils/errors';

const migrationFiles = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
  '0003_tenant_products.sql',
  '0004_tenant_product_sku_index.sql',
  '0005_tenant_suppliers.sql',
  '0006_add_sale_transactions_and_items.sql',
];
const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');

let database: Database.Database;
let salesService: typeof import('./service');
let salesRepository: typeof import('./repository');

function applyMigrationsIfNeeded(): void {
  const productsTable = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'")
    .get();
  if (productsTable) {
    return;
  }

  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) {
        database.exec(statement);
      }
    }
  }
}

function organizationContext(organizationId: string): OrganizationAccessContext {
  return { organizationId, userId: `user-${organizationId}`, role: 'Owner' };
}

function createOrganization(): string {
  const id = randomUUID();
  database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, `Org ${id}`);
  return id;
}

function createProduct(organizationId: string, quantity: number, reservedQuantity = 0): string {
  const id = randomUUID();
  database
    .prepare(
      `INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents)
       VALUES (?, ?, ?, ?, 250)`
    )
    .run(id, organizationId, `Product ${id}`, `SKU-${id}`);
  database
    .prepare(
      `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
       VALUES (?, ?, ?, ?, 0)`
    )
    .run(randomUUID(), id, quantity, reservedQuantity);
  return id;
}

function quantityFor(productId: string): number {
  return (
    database
      .prepare('SELECT quantity FROM inventory WHERE product_id = ?')
      .get(productId) as { quantity: number }
  ).quantity;
}

function countFor(table: 'sales' | 'stock_events', productId: string): number {
  return (
    database
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE product_id = ?`)
      .get(productId) as { count: number }
  ).count;
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';
  ({ sqlite: database } = await import('../../db'));
  salesService = await import('./service');
  salesRepository = await import('./repository');
  applyMigrationsIfNeeded();
});

describe('sales organization ownership', () => {
  it("rejects a sale using another organization's product", async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productB = createProduct(organizationB, 5);

    await assert.rejects(
      salesService.createSale(
        { productId: productB, quantity: 1 },
        organizationContext(organizationA)
      ),
      NotFoundError
    );
    assert.equal(countFor('sales', productB), 0);
  });

  it("does not deduct or create stock events for another organization's inventory", async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productB = createProduct(organizationB, 5);

    await assert.rejects(
      salesService.createSale(
        { productId: productB, quantity: 2 },
        organizationContext(organizationA)
      ),
      NotFoundError
    );
    assert.equal(quantityFor(productB), 5);
    assert.equal(countFor('stock_events', productB), 0);
    assert.equal(countFor('sales', productB), 0);
  });

  it('returns and identifies only sales owned by the active organization', async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productA = createProduct(organizationA, 4);
    const productB = createProduct(organizationB, 4);
    const saleA = randomUUID();
    const saleB = randomUUID();
    for (const [id, productId] of [
      [saleA, productA],
      [saleB, productB],
    ]) {
      database
        .prepare(
          `INSERT INTO sales
           (id, product_id, quantity, unit_price_in_cents, total_price_in_cents)
           VALUES (?, ?, 1, 250, 250)`
        )
        .run(id, productId);
    }

    assert.deepEqual(
      (await salesService.getSales(organizationContext(organizationA))).map((sale) => sale.id),
      [saleA]
    );
    assert.deepEqual(
      await salesService.getSalesByProductId(productB, organizationContext(organizationA)),
      []
    );
    await assert.rejects(
      salesService.getSaleById(saleB, organizationContext(organizationA)),
      NotFoundError
    );
  });

  it('continues to create a same-organization sale and deduct available stock', async () => {
    const organizationId = createOrganization();
    const productId = createProduct(organizationId, 8, 2);

    const sale = await salesService.createSale(
      { productId, quantity: 3 },
      organizationContext(organizationId)
    );

    assert.equal(sale.productId, productId);
    assert.equal(sale.quantity, 3);
    assert.equal(sale.totalPriceInCents, 750);
    assert.equal(quantityFor(productId), 5);
    assert.equal(countFor('stock_events', productId), 1);
    assert.equal(countFor('sales', productId), 1);
  });

  it('checks out multiple cart lines in one transaction and deducts their stock atomically', async () => {
    const organizationId = createOrganization();
    const productA = createProduct(organizationId, 9, 2);
    const productB = createProduct(organizationId, 4);

    const result = await salesService.checkout({ items: [
      { productId: productA, quantity: 2 },
      { productId: productB, quantity: 1 },
    ] }, organizationId);

    assert.equal(result.items.length, 2);
    assert.equal(result.transaction.totalPriceInCents, 750);
    assert.equal(
      (database.prepare('SELECT COUNT(*) AS count FROM sale_transactions WHERE id = ?')
        .get(result.transaction.id) as { count: number }).count,
      1
    );
    assert.equal(
      (database.prepare('SELECT COUNT(*) AS count FROM sale_items WHERE transaction_id = ?')
        .get(result.transaction.id) as { count: number }).count,
      2
    );
    assert.equal(quantityFor(productA), 7);
    assert.equal(quantityFor(productB), 3);
    assert.equal(countFor('sales', productA), 1);
    assert.equal(countFor('sales', productB), 1);
  });

  it('rejects an insufficient-stock cart without creating sales or deducting any stock', async () => {
    const organizationId = createOrganization();
    const productA = createProduct(organizationId, 8);
    const productB = createProduct(organizationId, 1);

    await assert.rejects(
      salesService.checkout({ items: [
        { productId: productA, quantity: 2 },
        { productId: productB, quantity: 2 },
      ] }, organizationId),
      /Insufficient stock/
    );

    assert.equal(quantityFor(productA), 8);
    assert.equal(quantityFor(productB), 1);
    assert.equal(
      (database.prepare('SELECT COUNT(*) AS count FROM sale_transactions WHERE organization_id = ?')
        .get(organizationId) as { count: number }).count,
      0
    );
    assert.equal(countFor('stock_events', productA), 0);
    assert.equal(countFor('sales', productA), 0);
  });

  it('rolls back all lines, stock events, and the sale transaction when a later item fails', async () => {
    const organizationId = createOrganization();
    const productA = createProduct(organizationId, 6);
    const productB = createProduct(organizationId, 6);
    const triggerName = `checkout_fail_${randomUUID().replaceAll('-', '')}`;
    database.exec(
      `CREATE TRIGGER ${triggerName}
       BEFORE INSERT ON sale_items
       WHEN NEW.product_id = '${productB}'
       BEGIN
         SELECT RAISE(ABORT, 'forced checkout item failure');
       END`
    );

    try {
      await assert.rejects(
        salesService.checkout({ items: [
          { productId: productA, quantity: 2 },
          { productId: productB, quantity: 1 },
        ] }, organizationId),
        /forced checkout item failure/
      );
      assert.equal(quantityFor(productA), 6);
      assert.equal(quantityFor(productB), 6);
      assert.equal(countFor('stock_events', productA), 0);
      assert.equal(countFor('stock_events', productB), 0);
      assert.equal(countFor('sales', productA), 0);
      assert.equal(countFor('sales', productB), 0);
      assert.equal(
        (database.prepare('SELECT COUNT(*) AS count FROM sale_transactions WHERE organization_id = ?')
          .get(organizationId) as { count: number }).count,
        0
      );
    } finally {
      database.exec(`DROP TRIGGER ${triggerName}`);
    }
  });

  it('scopes direct repository sale creation to the supplied organization', async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productA = createProduct(organizationA, 4);
    const productB = createProduct(organizationB, 4);
    const saleData = (productId: string) => ({
      productId,
      quantity: 2,
      unitPriceInCents: 250,
      totalPriceInCents: 500,
    });

    await assert.rejects(
      salesRepository.create(saleData(productB), organizationContext(organizationA)),
      NotFoundError
    );
    assert.equal(countFor('sales', productB), 0);

    const created = await salesRepository.create(
      saleData(productB),
      organizationContext(organizationB)
    );
    assert.equal(created.productId, productB);
    assert.equal(countFor('sales', productB), 1);
    assert.deepEqual(await salesRepository.findByProductId(productB, organizationA), []);
    assert.equal(
      (await salesRepository.findByProductId(productB, organizationB))[0]?.id,
      created.id
    );
    assert.equal(countFor('sales', productA), 0);
  });

  it('rolls back stock and stock events when sale insertion fails', async () => {
    const organizationId = createOrganization();
    const productId = createProduct(organizationId, 6);
    const triggerName = `sales_fail_${randomUUID().replaceAll('-', '')}`;
    database.exec(
      `CREATE TRIGGER ${triggerName}
       BEFORE INSERT ON sales
       WHEN NEW.product_id = '${productId}'
       BEGIN
         SELECT RAISE(ABORT, 'forced sales insert failure');
       END`
    );

    try {
      await assert.rejects(
        salesService.createSale(
          { productId, quantity: 2 },
          organizationContext(organizationId)
        ),
        /forced sales insert failure/
      );
      assert.equal(quantityFor(productId), 6);
      assert.equal(countFor('stock_events', productId), 0);
      assert.equal(countFor('sales', productId), 0);
    } finally {
      database.exec(`DROP TRIGGER ${triggerName}`);
    }
  });

  it('rejects access to the sales route without authentication', async () => {
    const middleware = createRequireOrganizationContext(database);
    const headers: IncomingHttpHeaders = { 'x-organization-id': randomUUID() };
    const request = { headers } as OrganizationRequest;
    let status: number | undefined;
    let nextCalls = 0;
    const response = {
      status(code: number) {
        status = code;
        return this;
      },
      json() {
        return this;
      },
    } as unknown as Response;

    await middleware(request, response, () => {
      nextCalls += 1;
    });

    assert.equal(status, 401);
    assert.equal(nextCalls, 0);
  });
});
