import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { IncomingHttpHeaders } from 'node:http';
import type { Response } from 'express';
import { after, before, describe, it } from 'node:test';
import {
  createRequireOrganizationContext,
  type OrganizationRequest,
} from '../../middleware/organization-context';
import { NotFoundError } from '../../utils/errors';

const migrationFiles = [
  '0000_soft_sabra.sql',
  '0001_organization_membership_foundation.sql',
  '0002_account_eligibility.sql',
  '0003_tenant_products.sql',
  '0004_tenant_product_sku_index.sql',
  '0005_tenant_suppliers.sql',
];
const migrationsDirectory = path.resolve(__dirname, '../../../drizzle');

let database: Database.Database;
let aiService: typeof import('./service');
let productsRepository: typeof import('../products/repository');
let salesRepository: typeof import('../sales/repository');
let stockEventsRepository: typeof import('../stock-events/repository');
let inventoryRepository: typeof import('../inventory/repository');
const organizationIds: string[] = [];
const productIds: string[] = [];
const userIds: string[] = [];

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

function createOrganization(): string {
  const id = randomUUID();
  database.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, `Org ${id}`);
  organizationIds.push(id);
  return id;
}

function createProduct(organizationId: string): string {
  const id = randomUUID();
  database
    .prepare(
      `INSERT INTO products (id, organization_id, name, sku, unit_price_in_cents)
       VALUES (?, ?, ?, ?, 250)`
    )
    .run(id, organizationId, `Product ${id}`, `SKU-${id}`);
  productIds.push(id);
  database
    .prepare(
      `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
       VALUES (?, ?, 7, 2, 1)`
    )
    .run(randomUUID(), id);
  return id;
}

function addSale(productId: string): void {
  database
    .prepare(
      `INSERT INTO sales
       (id, product_id, quantity, unit_price_in_cents, total_price_in_cents)
       VALUES (?, ?, 1, 250, 250)`
    )
    .run(randomUUID(), productId);
}

function addStockEvent(productId: string): void {
  database
    .prepare(
      `INSERT INTO stock_events (id, product_id, event_type, quantity, reason)
       VALUES (?, ?, 'STOCK_IN', 3, 'test fixture')`
    )
    .run(randomUUID(), productId);
}

async function authorizeOrganization(
  userId: string,
  organizationId: string
): Promise<{ status?: number; context?: OrganizationRequest['organization']; nextCalls: number }> {
  const middleware = createRequireOrganizationContext(database);
  const headers: IncomingHttpHeaders = { 'x-organization-id': organizationId };
  const request = { headers } as OrganizationRequest;
  request.user = {
    id: userId,
    email: `${userId}@example.test`,
    role: 'user' as const,
  };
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
  return { status, context: request.organization, nextCalls };
}

function deleteRows(table: string, column: string, ids: string[]): void {
  if (ids.length > 0) {
    database
      .prepare(`DELETE FROM ${table} WHERE ${column} IN (${ids.map(() => '?').join(', ')})`)
      .run(...ids);
  }
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'database/test-integration.db';
  ({ sqlite: database } = await import('../../db'));
  aiService = await import('./service');
  productsRepository = await import('../products/repository');
  salesRepository = await import('../sales/repository');
  stockEventsRepository = await import('../stock-events/repository');
  inventoryRepository = await import('../inventory/repository');
  applyMigrationsIfNeeded();
});

after(() => {
  deleteRows('sales', 'product_id', productIds);
  deleteRows('stock_events', 'product_id', productIds);
  deleteRows('inventory', 'product_id', productIds);
  deleteRows('products', 'id', productIds);
  deleteRows('organization_memberships', 'user_id', userIds);
  deleteRows('users', 'id', userIds);
  deleteRows('organizations', 'id', organizationIds);
});

describe('AI context organization isolation', () => {
  it('does not load or return another organization product context', async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const productB = createProduct(organizationB);
    addSale(productB);
    addStockEvent(productB);

    await assert.rejects(aiService.loadProductContext(productB, organizationA), NotFoundError);
    assert.equal(
      await productsRepository.findByIdForOrganization(productB, organizationA),
      undefined
    );
    assert.deepEqual(await salesRepository.findByProductId(productB, organizationA), []);
    assert.deepEqual(
      await stockEventsRepository.findByProductIdForOrganization(productB, organizationA),
      []
    );
    assert.equal(
      await inventoryRepository.findByProductIdForOrganization(productB, organizationA),
      undefined
    );
  });

  it('loads only the same organization product sales, stock events, and inventory', async () => {
    const organizationId = createOrganization();
    const productId = createProduct(organizationId);
    addSale(productId);
    addStockEvent(productId);

    const context = await aiService.loadProductContext(productId, organizationId);

    assert.equal(context.sales.length, 1);
    assert.equal(context.sales[0].productId, productId);
    assert.equal(context.stockEvents.length, 1);
    assert.equal(context.stockEvents[0].productId, productId);
    assert.deepEqual(context.inventorySnapshots, [
      {
        productId,
        quantity: 7,
        reservedQuantity: 2,
        reorderLevel: 1,
      },
    ]);
  });

  it('rejects organization selection when the authenticated user lacks active membership', async () => {
    const organizationA = createOrganization();
    const organizationB = createOrganization();
    const userId = randomUUID();
    database
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, is_active)
         VALUES (?, ?, ?, 'test-hash', 'user', 1)`
      )
      .run(userId, userId, `${userId}@example.test`);
    userIds.push(userId);
    database
      .prepare(
        `INSERT INTO organization_memberships
         (id, organization_id, user_id, role, status)
         VALUES (?, ?, ?, 'Owner', 'active')`
      )
      .run(randomUUID(), organizationA, userId);

    const unauthorized = await authorizeOrganization(userId, organizationB);
    assert.equal(unauthorized.status, 404);
    assert.equal(unauthorized.nextCalls, 0);
    assert.equal(unauthorized.context, undefined);

    const authorized = await authorizeOrganization(userId, organizationA);
    assert.equal(authorized.nextCalls, 1);
    assert.equal(authorized.context?.organizationId, organizationA);
    assert.equal(authorized.context?.userId, userId);
  });

});
