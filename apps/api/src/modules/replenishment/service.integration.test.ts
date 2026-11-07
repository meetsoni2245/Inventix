import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { before, describe, it } from 'node:test';
import type { OrganizationAccessContext } from '../organizations/repository';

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
let replenishmentService: typeof import('./service');

function context(organizationId: string): OrganizationAccessContext {
  return { organizationId, userId: `user-${organizationId}`, role: 'Owner' };
}

function createOrganization(): string {
  const id = randomUUID();
  database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, `Org ${id}`);
  return id;
}

function createProduct(organizationId: string, quantity: number, reorderLevel: number): string {
  const id = randomUUID();
  database.prepare(
    'INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents) VALUES (?, ?, ?, ?, 250)'
  ).run(id, organizationId, `Product ${id}`, `SKU-${id}`);
  database.prepare(
    'INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level) VALUES (?, ?, ?, 0, ?)'
  ).run(randomUUID(), id, quantity, reorderLevel);
  return id;
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = ':memory:';
  ({ sqlite: database } = await import('../../db'));
  replenishmentService = await import('./service');
  for (const filename of migrationFiles) {
    const migration = readFileSync(path.join(migrationsDirectory, filename), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) database.exec(statement);
    }
  }
});

describe('replenishment suggestions and request ownership', () => {
  it('loads low-stock suggestions, creates, edits, and deletes a pending request', async () => {
    const organizationId = createOrganization();
    const productId = createProduct(organizationId, 2, 5);
    const suggestions = await replenishmentService.getReplenishmentSuggestions(context(organizationId));
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0]?.productId, productId);
    assert.equal(suggestions[0]?.availableQuantity, 2);
    assert.equal(suggestions[0]?.suggestedQuantity, 8);

    const request = await replenishmentService.createReplenishment({
      productId,
      recommendedQuantity: suggestions[0]!.suggestedQuantity,
      reason: 'Below reorder level',
    }, context(organizationId));
    assert.equal(request.status, 'pending');
    await assert.rejects(
      replenishmentService.createReplenishment({ productId, recommendedQuantity: 1 }, context(organizationId)),
      /already exists/
    );

    const updated = await replenishmentService.updateReplenishment(request.id, {
      recommendedQuantity: 12,
      reason: 'Updated forecast',
    }, context(organizationId));
    assert.equal(updated.recommendedQuantity, 12);
    assert.equal(updated.reason, 'Updated forecast');
    assert.deepEqual((await replenishmentService.getReplenishments(context(organizationId))).map(({ id }) => id), [request.id]);

    await replenishmentService.deleteReplenishment(request.id, context(organizationId));
    assert.deepEqual(await replenishmentService.getReplenishments(context(organizationId)), []);
  });

  it('does not expose, edit, or delete another organization’s request', async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productB = createProduct(organizationB, 1, 4);
    const request = await replenishmentService.createReplenishment({
      productId: productB,
      recommendedQuantity: 7,
    }, context(organizationB));

    assert.deepEqual(await replenishmentService.getReplenishments(context(organizationA)), []);
    assert.deepEqual(await replenishmentService.getReplenishmentSuggestions(context(organizationA)), []);
    await assert.rejects(
      replenishmentService.updateReplenishment(request.id, { recommendedQuantity: 9 }, context(organizationA)),
      /not found/
    );
    await assert.rejects(replenishmentService.deleteReplenishment(request.id, context(organizationA)), /not found/);
    assert.equal((await replenishmentService.getReplenishments(context(organizationB))).length, 1);
  });
});
