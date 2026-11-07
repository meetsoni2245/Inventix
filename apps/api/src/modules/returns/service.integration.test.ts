import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { before, describe, it } from 'node:test';
import type { OrganizationAccessContext } from '../organizations/repository';
import { returnStatusSchema } from './schema';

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
let database: Database.Database;
let returnsService: typeof import('./service');

function context(organizationId: string): OrganizationAccessContext {
  return { organizationId, userId: `user-${organizationId}`, role: 'Owner' };
}

function createOrganization(): string {
  const id = randomUUID();
  database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, `Org ${id}`);
  return id;
}

function createSoldProduct(organizationId: string): string {
  const id = randomUUID();
  database.prepare(
    'INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents) VALUES (?, ?, ?, ?, 250)'
  ).run(id, organizationId, `Product ${id}`, `SKU-${id}`);
  database.prepare(
    'INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level) VALUES (?, ?, 4, 0, 1)'
  ).run(randomUUID(), id);
  database.prepare(
    'INSERT INTO sales (id, product_id, quantity, unit_price_in_cents, total_price_in_cents) VALUES (?, ?, 10, 250, 2500)'
  ).run(randomUUID(), id);
  return id;
}

function quantityFor(productId: string): number {
  return (database.prepare('SELECT quantity FROM inventory WHERE product_id = ?').get(productId) as { quantity: number }).quantity;
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';
  ({ sqlite: database } = await import('../../db'));
  returnsService = await import('./service');
  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) database.exec(statement);
    }
  }
});

describe('returns status, restocking and organization ownership', () => {
  it('creates pending returns, permits approved/rejected/received transitions and restocks only on receipt', async () => {
    assert.deepEqual(['pending', 'approved', 'rejected', 'received'].map((status) => returnStatusSchema.parse(status)), ['pending', 'approved', 'rejected', 'received']);
    const organizationId = createOrganization();
    const productId = createSoldProduct(organizationId);
    const [approved] = await returnsService.createReturn({ productId, quantity: 1 }, context(organizationId));
    const [rejected] = await returnsService.createReturn({ productId, quantity: 1 }, context(organizationId));
    const [pending] = await returnsService.createReturn({ productId, quantity: 1 }, context(organizationId));
    assert.ok(approved && rejected && pending);
    assert.equal(approved.status, 'pending');
    const before = quantityFor(productId);
    assert.equal((await returnsService.updateReturn(approved.id, { status: 'approved' }, context(organizationId))).status, 'approved');
    assert.equal(quantityFor(productId), before);
    assert.equal((await returnsService.updateReturn(rejected.id, { status: 'rejected' }, context(organizationId))).status, 'rejected');
    await assert.rejects(returnsService.updateReturn(pending.id, { status: 'received' }, context(organizationId)), /Cannot change return status/);

    const received = await returnsService.updateReturn(approved.id, { status: 'received' }, context(organizationId));
    assert.equal(received.status, 'received');
    assert.equal(quantityFor(productId), before + 1);
    const event = database.prepare('SELECT event_type AS eventType, quantity FROM stock_events WHERE product_id = ?').get(productId) as { eventType: string; quantity: number };
    assert.deepEqual(event, { eventType: 'RETURN', quantity: 1 });
  });

  it('prevents cross-organization reads and updates', async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productB = createSoldProduct(organizationB);
    const [record] = await returnsService.createReturn({ productId: productB, quantity: 1 }, context(organizationB));

    await assert.rejects(returnsService.getReturnById(record!.id, context(organizationA)), /not found/);
    await assert.rejects(returnsService.updateReturn(record!.id, { status: 'approved' }, context(organizationA)), /not found/);
    assert.equal((await returnsService.getReturns(context(organizationA))).length, 0);
    assert.equal(quantityFor(productB), 4);
  });
});
