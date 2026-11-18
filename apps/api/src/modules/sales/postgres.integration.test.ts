import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import type { PostgresDb } from '../auth/postgres';
import * as schema from '../../db/schema.pg';
import { openPostgresTestDatabase } from '../../db/postgres-test';
import type { PostgresSalesService } from './postgres';

type TestFixture = {
  organizationId: string;
  productIds: string[];
};

let database: PostgresDb;
let closeDatabase: (() => Promise<void>) | undefined;
let salesService: PostgresSalesService;
const activeFixtures: TestFixture[] = [];

async function createFixture(stockQuantities: number[]): Promise<TestFixture> {
  const [organization] = await database
    .insert(schema.organizations)
    .values({ name: `PostgreSQL integration ${randomUUID()}` })
    .returning({ id: schema.organizations.id });
  assert.ok(organization, 'test organization should be created');

  const fixture: TestFixture = { organizationId: organization.id, productIds: [] };
  activeFixtures.push(fixture);

  for (const quantity of stockQuantities) {
    const productId = randomUUID();
    await database.insert(schema.products).values({
      id: productId,
      organizationId: fixture.organizationId,
      name: `Integration product ${productId}`,
      sku: `PG-${productId}`,
      unitPriceInMinorUnits: 250,
    });
    await database.insert(schema.inventory).values({
      organizationId: fixture.organizationId,
      productId,
      quantity,
      reservedQuantity: 0,
      reorderLevel: 0,
    });
    fixture.productIds.push(productId);
  }

  return fixture;
}

async function cleanFixture(fixture: TestFixture): Promise<void> {
  const organizationId = fixture.organizationId;
  await database
    .delete(schema.saleIdempotencyKeys)
    .where(eq(schema.saleIdempotencyKeys.organizationId, organizationId));
  await database
    .delete(schema.saleItems)
    .where(eq(schema.saleItems.organizationId, organizationId));
  await database
    .delete(schema.stockEvents)
    .where(eq(schema.stockEvents.organizationId, organizationId));
  await database
    .delete(schema.saleTransactions)
    .where(eq(schema.saleTransactions.organizationId, organizationId));
  await database
    .delete(schema.inventory)
    .where(eq(schema.inventory.organizationId, organizationId));
  await database.delete(schema.products).where(eq(schema.products.organizationId, organizationId));
  await database.delete(schema.organizations).where(eq(schema.organizations.id, organizationId));
}

before(async () => {
  const testDatabase = await openPostgresTestDatabase();
  database = testDatabase.db as PostgresDb;
  closeDatabase = testDatabase.close;

  // Import only after the test URL has been installed as DATABASE_URL. The
  // service's default production adapter is therefore also test-database-only.
  const { createPostgresSalesService } = await import('./postgres.js');
  salesService = createPostgresSalesService(database);
});

after(async () => {
  if (closeDatabase) await closeDatabase();
});

afterEach(async () => {
  while (activeFixtures.length > 0) {
    const fixture = activeFixtures.pop();
    if (fixture) await cleanFixture(fixture);
  }
});

describe('PostgreSQL sales service against a real PostgreSQL database', () => {
  it('persists checkout writes and replays an idempotent request without deducting stock twice', async () => {
    const fixture = await createFixture([8]);
    const [productId] = fixture.productIds;
    assert.ok(productId);
    const idempotencyKey = `pg-checkout-${randomUUID()}`;
    const request = { items: [{ productId, quantity: 2 }] };

    const firstReceipt = await salesService.checkout(
      fixture.organizationId,
      request,
      idempotencyKey
    );
    assert.equal(firstReceipt.transaction.totalPriceInCents, 500);
    assert.equal(firstReceipt.items.length, 1);
    assert.equal(firstReceipt.items[0]?.quantity, 2);

    const replayedReceipt = await salesService.checkout(
      fixture.organizationId,
      request,
      idempotencyKey
    );
    assert.deepEqual(replayedReceipt, firstReceipt);

    const [inventory] = await database
      .select({ quantity: schema.inventory.quantity })
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, productId));
    assert.equal(inventory?.quantity, 6);

    const transactions = await database
      .select({ id: schema.saleTransactions.id })
      .from(schema.saleTransactions)
      .where(eq(schema.saleTransactions.organizationId, fixture.organizationId));
    const items = await database
      .select({ id: schema.saleItems.id })
      .from(schema.saleItems)
      .where(eq(schema.saleItems.organizationId, fixture.organizationId));
    const events = await database
      .select({ id: schema.stockEvents.id })
      .from(schema.stockEvents)
      .where(eq(schema.stockEvents.organizationId, fixture.organizationId));

    assert.equal(transactions.length, 1);
    assert.equal(items.length, 1);
    assert.equal(events.length, 1);

    await assert.rejects(
      salesService.checkout(
        fixture.organizationId,
        { items: [{ productId, quantity: 1 }] },
        idempotencyKey
      ),
      /different checkout/
    );
  });

  it('does not allow a sale to reference another organization product', async () => {
    const organizationA = await createFixture([3]);
    const organizationB = await createFixture([4]);
    const [foreignProductId] = organizationB.productIds;
    assert.ok(foreignProductId);

    await assert.rejects(
      salesService.checkout(organizationA.organizationId, {
        items: [{ productId: foreignProductId, quantity: 1 }],
      }),
      /not found/
    );

    const [foreignInventory] = await database
      .select({ quantity: schema.inventory.quantity })
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, foreignProductId));
    const organizationASales = await database
      .select({ id: schema.saleTransactions.id })
      .from(schema.saleTransactions)
      .where(eq(schema.saleTransactions.organizationId, organizationA.organizationId));

    assert.equal(foreignInventory?.quantity, 4);
    assert.equal(organizationASales.length, 0);
  });

  it('does not persist a sale or change inventory when the requested stock is insufficient', async () => {
    const fixture = await createFixture([1]);
    const [productId] = fixture.productIds;
    assert.ok(productId);

    await assert.rejects(
      salesService.checkout(fixture.organizationId, { items: [{ productId, quantity: 2 }] }),
      /Insufficient stock/
    );

    const [inventory] = await database
      .select({ quantity: schema.inventory.quantity })
      .from(schema.inventory)
      .where(eq(schema.inventory.productId, productId));
    const transactions = await database
      .select({ id: schema.saleTransactions.id })
      .from(schema.saleTransactions)
      .where(eq(schema.saleTransactions.organizationId, fixture.organizationId));
    const events = await database
      .select({ id: schema.stockEvents.id })
      .from(schema.stockEvents)
      .where(eq(schema.stockEvents.organizationId, fixture.organizationId));

    assert.equal(inventory?.quantity, 1);
    assert.equal(transactions.length, 0);
    assert.equal(events.length, 0);
  });
});
