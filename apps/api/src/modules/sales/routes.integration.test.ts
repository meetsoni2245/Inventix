import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { before, after, describe, it } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';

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

let database: any;
let salesRouter: any;
let authenticate: any;
let errorHandler: any;
let envModule: { JWT_SECRET: string };

let server: ReturnType<typeof createServer> | undefined;
let port: number | undefined;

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

function createUser(id: string, email = `${id}@example.test`, role = 'user', isActive = 1): void {
  database
    .prepare(
      `INSERT INTO users (id, name, email, password_hash, role, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, id, email, 'synthetic-hash', role, isActive);
}

function createOrganization(id: string, name = `Org ${id}`, status = 'active'): void {
  database.prepare('INSERT INTO organizations (id, name, status) VALUES (?, ?, ?)').run(id, name, status);
}

function createMembership(id: string, organizationId: string, userId: string, role = 'Owner', status = 'active'): void {
  const endedAt = status === 'removed' ? '2026-01-01' : null;
  database
    .prepare(
      `INSERT INTO organization_memberships
       (id, organization_id, user_id, role, status, ended_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, organizationId, userId, role, status, endedAt);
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

function tokenFor(userId: string): string {
  return jwt.sign(
    { sub: userId, role: 'user', email: `${userId}@example.test` },
    envModule.JWT_SECRET,
    { expiresIn: '8h' }
  );
}

async function request(
  method: string,
  pathname: string,
  body: unknown,
  token: string | undefined,
  organizationId: string | undefined
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (organizationId !== undefined) {
    headers['x-organization-id'] = organizationId;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { message: text } };
    }
  }
  return { status: response.status, body: data };
}

before(async () => {
  // The test database guard only protects the dedicated test database when
  // NODE_ENV is "test". Set it before importing any db-touching module so the
  // development database is never used by tests.
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';

  ({ sqlite: database } = await import('../../db'));
  ({ default: salesRouter } = await import('./routes'));
  ({ authenticate } = await import('../../middleware/auth'));
  ({ errorHandler } = await import('../../middleware/error-handler'));
  ({ env: envModule } = await import('../../config/env'));

  applyMigrationsIfNeeded();

  const app = express();
  app.use(express.json());
  app.use(authenticate);
  app.use('/sales', salesRouter);
  app.use(errorHandler);

  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server!.address() as AddressInfo;
  port = address.port;
});

after(() => {
  server?.close();
  database?.close();
});

describe('Sales mounted API', () => {
  let organizationA: string;
  let userA: string;
  let productA: string;

  before(async () => {
    organizationA = randomUUID();
    userA = randomUUID();
    createOrganization(organizationA, 'Org A');
    createUser(userA, `${userA}@example.test`, 'user', 1);
    createMembership(randomUUID(), organizationA, userA, 'Owner');
    productA = createProduct(organizationA, 10, 0);
  });

  it('rejects requests without authentication', async () => {
    const res = await request('POST', '/sales', { productId: productA, quantity: 1 }, undefined, organizationA);
    assert.equal(res.status, 401);
  });

  it('rejects requests without an organization context', async () => {
    const res = await request('POST', '/sales', { productId: productA, quantity: 1 }, tokenFor(userA), undefined);
    assert.equal(res.status, 400);
  });

  it('creates a sale, deducts stock, and creates a stock event', async () => {
    const res = await request('POST', '/sales', { productId: productA, quantity: 3 }, tokenFor(userA), organizationA);
    assert.equal(res.status, 201);
    assert.equal(res.body.productId, productA);
    assert.equal(res.body.quantity, 3);
    assert.equal(res.body.totalPriceInCents, 750);
    assert.equal(quantityFor(productA), 7);
    assert.equal(countFor('stock_events', productA), 1);
    assert.equal(countFor('sales', productA), 1);
  });

  it('processes a multi-product cart through one checkout transaction and returns its receipt data', async () => {
    const productOne = createProduct(organizationA, 10);
    const productTwo = createProduct(organizationA, 7);
    const result = await request('POST', '/sales/checkout', { items: [
      { productId: productOne, quantity: 2 },
      { productId: productTwo, quantity: 3 },
    ] }, tokenFor(userA), organizationA);

    assert.equal(result.status, 201);
    assert.equal(result.body.items.length, 2);
    assert.equal(result.body.transaction.totalPriceInCents, 1250);
    assert.equal(quantityFor(productOne), 8);
    assert.equal(quantityFor(productTwo), 4);
    assert.equal(countFor('sales', productOne), 1);
    assert.equal(countFor('sales', productTwo), 1);
    assert.equal(countFor('stock_events', productOne), 1);
    assert.equal(countFor('stock_events', productTwo), 1);
    assert.equal(
      (database.prepare('SELECT COUNT(*) AS count FROM sale_transactions WHERE id = ?')
        .get(result.body.transaction.id) as { count: number }).count,
      1
    );

    const receipt = await request(
      'GET',
      `/sales/transactions/${result.body.transaction.id}`,
      undefined,
      tokenFor(userA),
      organizationA
    );
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.transaction.id, result.body.transaction.id);
    assert.equal(receipt.body.items.length, 2);
  });

  it('records the provided soldAt when given', async () => {
    const productId = createProduct(organizationA, 10, 0);
    const soldAt = '2026-01-15T09:00:00Z';
    const res = await request(
      'POST',
      '/sales',
      { productId, quantity: 2, soldAt },
      tokenFor(userA),
      organizationA
    );
    assert.equal(res.status, 201);
    assert.equal(res.body.soldAt, soldAt);
  });

  it('rejects an invalid soldAt date', async () => {
    const res = await request(
      'POST',
      '/sales',
      { productId: productA, quantity: 1, soldAt: 'not-a-date' },
      tokenFor(userA),
      organizationA
    );
    assert.equal(res.status, 400);
  });

  it('rejects invalid quantities at the API boundary', async () => {
    const token = tokenFor(userA);
    const beforeQty = quantityFor(productA);
    const beforeSales = countFor('sales', productA);
    for (const quantity of [0, -1, 1.5, 'abc', null, undefined]) {
      const res = await request('POST', '/sales', { productId: productA, quantity }, token, organizationA);
      assert.equal(res.status, 400, `quantity ${JSON.stringify(quantity)} should be rejected with 400`);
    }
    assert.equal(quantityFor(productA), beforeQty);
    assert.equal(countFor('sales', productA), beforeSales);
  });

  it('allows a sale up to available stock and blocks the next one beyond it', async () => {
    const productId = createProduct(organizationA, 5, 0); // available = 5
    const token = tokenFor(userA);

    let res = await request('POST', '/sales', { productId, quantity: 3 }, token, organizationA);
    assert.equal(res.status, 201);
    assert.equal(quantityFor(productId), 2);

    res = await request('POST', '/sales', { productId, quantity: 2 }, token, organizationA);
    assert.equal(res.status, 201);
    assert.equal(quantityFor(productId), 0);

    // Nothing is available; a request for 1 must not oversell.
    res = await request('POST', '/sales', { productId, quantity: 1 }, token, organizationA);
    assert.equal(res.status, 409);
    assert.equal(quantityFor(productId), 0);
    assert.equal(countFor('sales', productId), 2);
  });

  it('rejects a sale when nothing is available because stock is fully reserved', async () => {
    const productId = createProduct(organizationA, 5, 5); // available = 0
    const before = quantityFor(productId);

    const res = await request('POST', '/sales', { productId, quantity: 1 }, tokenFor(userA), organizationA);
    assert.equal(res.status, 409);

    assert.equal(quantityFor(productId), before);
    assert.equal(countFor('sales', productId), 0);
    assert.equal(countFor('stock_events', productId), 0);
  });

  it('rejects an insufficient stock sale and leaves the database unchanged', async () => {
    const productId = createProduct(organizationA, 4, 0);
    const res = await request('POST', '/sales', { productId, quantity: 9 }, tokenFor(userA), organizationA);
    assert.equal(res.status, 409);

    assert.equal(quantityFor(productId), 4);
    assert.equal(countFor('sales', productId), 0);
    assert.equal(countFor('stock_events', productId), 0);
  });

  it('returns 404 for an unknown product and leaves stock unchanged', async () => {
    const beforeQty = quantityFor(productA);
    const res = await request('POST', '/sales', { productId: randomUUID(), quantity: 1 }, tokenFor(userA), organizationA);
    assert.equal(res.status, 404);
    assert.equal(quantityFor(productA), beforeQty);
  });

  it('gets a sale by id and lists sales scoped to the organization', async () => {
    const res = await request('POST', '/sales', { productId: productA, quantity: 2 }, tokenFor(userA), organizationA);
    assert.equal(res.status, 201);
    const saleId = res.body.id;

    const byId = await request('GET', `/sales/${saleId}`, undefined, tokenFor(userA), organizationA);
    assert.equal(byId.status, 200);
    assert.equal(byId.body.id, saleId);

    const list = await request('GET', '/sales', undefined, tokenFor(userA), organizationA);
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body));
    assert.ok(list.body.some((sale: { id: string }) => sale.id === saleId));
  });

  it('blocks cross-tenant sale creation on another organization product', async () => {
    const organizationB = randomUUID();
    const userB = randomUUID();
    createOrganization(organizationB, 'Org B');
    createUser(userB, `${userB}@example.test`, 'user', 1);
    createMembership(randomUUID(), organizationB, userB, 'Owner');
    const productB = createProduct(organizationB, 5, 0);

    // Organization A user attempts to sell Organization B's product.
    const res = await request('POST', '/sales', { productId: productB, quantity: 1 }, tokenFor(userA), organizationA);
    assert.equal(res.status, 404);

    assert.equal(quantityFor(productB), 5);
    assert.equal(countFor('sales', productB), 0);
    assert.equal(countFor('stock_events', productB), 0);
  });

  it('blocks cross-tenant access to another organization sale', async () => {
    const organizationB = randomUUID();
    const userB = randomUUID();
    createOrganization(organizationB, 'Org B');
    createUser(userB, `${userB}@example.test`, 'user', 1);
    createMembership(randomUUID(), organizationB, userB, 'Owner');
    const productB = createProduct(organizationB, 6, 0);

    const created = await request('POST', '/sales', { productId: productB, quantity: 1 }, tokenFor(userB), organizationB);
    assert.equal(created.status, 201);
    const saleId = created.body.id;

    // Organization A user must not read Organization B's sale.
    const byId = await request('GET', `/sales/${saleId}`, undefined, tokenFor(userA), organizationA);
    assert.equal(byId.status, 404);

    // Organization A's sale list must not contain Organization B's sale.
    const list = await request('GET', '/sales', undefined, tokenFor(userA), organizationA);
    assert.equal(list.status, 200);
    assert.ok(!(list.body as { productId: string }[]).some((sale) => sale.productId === productB));
  });


  it('blocks cross-tenant access to sales by another organization product id', async () => {
    const organizationB = randomUUID();
    const userB = randomUUID();

    createOrganization(organizationB, 'Org B');
    createUser(userB, `${userB}@example.test`, 'user', 1);
    createMembership(randomUUID(), organizationB, userB, 'Owner');

    const productB = createProduct(organizationB, 6, 0);

    // Organization B creates a sale for its own product.
    const created = await request(
      'POST',
      '/sales',
      { productId: productB, quantity: 1 },
      tokenFor(userB),
      organizationB
    );

    assert.equal(created.status, 201);

    // Organization A must not see Organization B's sales.
    const response = await request(
      'GET',
      `/sales/product/${productB}`,
      undefined,
      tokenFor(userA),
      organizationA
    );

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, []);
  });

});
