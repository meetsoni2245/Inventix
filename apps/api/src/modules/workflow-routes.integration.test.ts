import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createAuthenticate } from '../middleware/authentication';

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
const migrationsDirectory = path.resolve(__dirname, '../../drizzle');
const jwtSecret = 'workflow-routes-test-signing-secret-32';
let database: Database.Database;
let server: Server;
let baseUrl: string;

function token(userId: string): string {
  return jwt.sign({ sub: userId, role: 'user' }, jwtSecret, { expiresIn: '5m' });
}

function createOrganization(userId: string): string {
  const organizationId = randomUUID();
  database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(organizationId, `Org ${organizationId}`);
  database.prepare('INSERT INTO organization_memberships (id, organization_id, user_id, role) VALUES (?, ?, ?, ?)')
    .run(randomUUID(), organizationId, userId, 'Owner');
  return organizationId;
}

function createProduct(organizationId: string, name: string, quantity: number, reorderLevel: number): string {
  const productId = randomUUID();
  database.prepare(
    'INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents) VALUES (?, ?, ?, ?, 250)'
  ).run(productId, organizationId, name, `SKU-${productId}`);
  database.prepare(
    'INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level) VALUES (?, ?, ?, 0, ?)'
  ).run(randomUUID(), productId, quantity, reorderLevel);
  database.prepare(
    'INSERT INTO sales (id, product_id, quantity, unit_price_in_cents, total_price_in_cents) VALUES (?, ?, 8, 250, 2000)'
  ).run(randomUUID(), productId);
  return productId;
}

async function request(method: string, route: string, userId: string, organizationId: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${token(userId)}`,
      'x-organization-id': organizationId,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';
  ({ sqlite: database } = await import('../db'));
  const [{ default: returnsRouter }, { default: replenishmentRouter }, { errorHandler }] = await Promise.all([
    import('./returns/routes'),
    import('./replenishment/routes'),
    import('../middleware/error-handler'),
  ]);
  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) database.exec(statement);
    }
  }

  const app = express();
  app.use(express.json());
  app.use(createAuthenticate(async (id) => {
    const user = database.prepare('SELECT id, email, role, is_active AS isActive FROM users WHERE id = ?')
      .get(id) as { id: string; email: string; role: string; isActive: number } | undefined;
    return user;
  }, jwtSecret));
  app.use('/api/returns', returnsRouter);
  app.use('/api/replenishments', replenishmentRouter);
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
});

describe('authenticated Returns and Replenishment API workflows', () => {
  it('creates and transitions returns, restocks on received, and enforces tenant ownership', async () => {
    const userA = randomUUID();
    const userB = randomUUID();
    for (const userId of [userA, userB]) {
      database.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
        .run(userId, userId, `${userId}@test.invalid`, 'test-hash', 'user');
    }
    const organizationA = createOrganization(userA);
    const organizationB = createOrganization(userB);
    const productA = createProduct(organizationA, 'Returnable product', 3, 1);
    const productB = createProduct(organizationB, 'Other tenant product', 5, 1);

    const created = await request('POST', '/api/returns', userA, organizationA, {
      items: [{ productId: productA, quantity: 2 }], reason: 'Damaged packaging',
    });
    assert.equal(created.status, 201);
    const returnId = created.body[0].id as string;
    assert.equal(created.body[0].status, 'pending');
    assert.equal(created.body[0].reason, 'Damaged packaging');
    assert.equal((database.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(productA) as { quantity: number }).quantity, 3);

    const invalidTransition = await request('PATCH', `/api/returns/${returnId}`, userA, organizationA, { status: 'received' });
    assert.equal(invalidTransition.status, 409);
    assert.equal((await request('PATCH', `/api/returns/${returnId}`, userA, organizationA, { status: 'approved' })).status, 200);
    assert.equal((database.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(productA) as { quantity: number }).quantity, 3);
    const received = await request('PATCH', `/api/returns/${returnId}`, userA, organizationA, { status: 'received' });
    assert.equal(received.status, 200);
    assert.equal(received.body.status, 'received');
    assert.equal((database.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(productA) as { quantity: number }).quantity, 5);
    assert.equal((database.prepare('SELECT event_type AS eventType, quantity FROM stock_events WHERE product_id = ?').get(productA) as { eventType: string; quantity: number }).eventType, 'RETURN');

    const createdB = await request('POST', '/api/returns', userB, organizationB, { productId: productB, quantity: 1 });
    const returnBId = createdB.body[0].id as string;
    assert.equal((await request('GET', `/api/returns/${returnBId}`, userA, organizationA)).status, 404);
    assert.equal((await request('PATCH', `/api/returns/${returnBId}`, userA, organizationA, { status: 'rejected' })).status, 404);
  });

  it('loads suggestions, creates, edits, deletes requests, and hides another tenant’s records', async () => {
    const userA = randomUUID();
    const userB = randomUUID();
    for (const userId of [userA, userB]) {
      database.prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
        .run(userId, userId, `${userId}@test.invalid`, 'test-hash', 'user');
    }
    const organizationA = createOrganization(userA);
    const organizationB = createOrganization(userB);
    const productA = createProduct(organizationA, 'Low stock product', 2, 5);
    const productB = createProduct(organizationB, 'Other tenant low stock', 1, 4);

    const suggestions = await request('GET', '/api/replenishments/suggestions', userA, organizationA);
    assert.equal(suggestions.status, 200);
    assert.equal(suggestions.body.length, 1);
    assert.equal(suggestions.body[0].productId, productA);
    const created = await request('POST', '/api/replenishments', userA, organizationA, {
      productId: productA, recommendedQuantity: 8, reason: 'Low stock',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'pending');
    const requestId = created.body.id as string;
    const updated = await request('PATCH', `/api/replenishments/${requestId}`, userA, organizationA, {
      recommendedQuantity: 11, reason: 'Updated forecast',
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.recommendedQuantity, 11);
    assert.equal(updated.body.reason, 'Updated forecast');
    assert.equal((await request('GET', '/api/replenishments', userA, organizationA)).body.length, 1);

    const createdB = await request('POST', '/api/replenishments', userB, organizationB, {
      productId: productB, recommendedQuantity: 7,
    });
    const requestBId = createdB.body.id as string;
    assert.equal((await request('PATCH', `/api/replenishments/${requestBId}`, userA, organizationA, { reason: 'cross tenant' })).status, 404);
    assert.equal((await request('DELETE', `/api/replenishments/${requestBId}`, userA, organizationA)).status, 404);

    assert.equal((await request('DELETE', `/api/replenishments/${requestId}`, userA, organizationA)).status, 200);
    assert.deepEqual((await request('GET', '/api/replenishments', userA, organizationA)).body, []);
  });
});
