import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import { createTenantProductRepository } from './tenant-repository';
import { createSyntheticProductStore } from './tenant-repository.test'; // reuse helper

function orgContext(id: string) {
  return { organizationId: id, userId: 'u', role: 'Staff' as const };
}

function createSkuScopedRepository(database: Database.Database) {
  const persistence = createSyntheticProductStore(database);
  database.exec(
    'CREATE UNIQUE INDEX synthetic_products_sku_org_unique ON synthetic_products (organization_id, sku)'
  );
  return createTenantProductRepository(persistence);
}

describe('SKU tenant-scoped uniqueness', () => {
  it('allows same SKU in different organizations', async () => {
    const db = new Database(':memory:');
    const repo = createSkuScopedRepository(db);
    const orgA = orgContext('org-a');
    const orgB = orgContext('org-b');
    await repo.create(orgA, { name: 'A', sku: 'SKU-1', unitPriceInCents: 100 });
    await repo.create(orgB, { name: 'B', sku: 'SKU-1', unitPriceInCents: 200 });
    db.close();
  });

  it('rejects duplicate SKU within the same organization', async () => {
    const db = new Database(':memory:');
    const repo = createSkuScopedRepository(db);
    const org = orgContext('org-x');
    await repo.create(org, { name: 'First', sku: 'DUP', unitPriceInCents: 100 });
    await assert.rejects(
      () => repo.create(org, { name: 'Second', sku: 'DUP', unitPriceInCents: 200 }),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_CONSTRAINT_UNIQUE'
    );
    db.close();
  });
});
