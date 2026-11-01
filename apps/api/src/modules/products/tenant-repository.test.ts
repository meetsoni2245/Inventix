import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { Product } from '../../db/schema';
import {
  createTenantProductRepository,
  type OrganizationProductPersistence,
} from './tenant-repository';

function context(organizationId: string, userId: string): OrganizationAccessContext {
  return { organizationId, userId, role: 'Staff' };
}

export function createSyntheticProductStore(
  database: Database.Database
): OrganizationProductPersistence {
  database.exec(`
    CREATE TABLE synthetic_products (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      sku TEXT NOT NULL,
      description TEXT,
      category TEXT,
      barcode TEXT,
      unit_price_in_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  return {
    async findAll(organizationId) {
      return database
        .prepare(
          `SELECT id, name, sku, description, category, barcode,
                  unit_price_in_cents AS unitPriceInCents,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM synthetic_products
           WHERE organization_id = ?
           ORDER BY id`
        )
        .all(organizationId) as Product[];
    },

    async findById(organizationId, productId) {
      return database
        .prepare(
          `SELECT id, name, sku, description, category, barcode,
                  unit_price_in_cents AS unitPriceInCents,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM synthetic_products
           WHERE organization_id = ? AND id = ?`
        )
        .get(organizationId, productId) as Product | undefined;
    },

    async findBySku(organizationId, sku) {
      return database
        .prepare(
          `SELECT id, name, sku, description, category, barcode,
                  unit_price_in_cents AS unitPriceInCents,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM synthetic_products
           WHERE organization_id = ? AND sku = ?`
        )
        .get(organizationId, sku) as Product | undefined;
    },

    async findByBarcode(organizationId, barcode) {
      return database
        .prepare(
          `SELECT id, name, sku, description, category, barcode,
                  unit_price_in_cents AS unitPriceInCents,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM synthetic_products
           WHERE organization_id = ? AND barcode = ?`
        )
        .get(organizationId, barcode) as Product | undefined;
    },

    async create(organizationId, data) {
      const id = crypto.randomUUID();
      database
        .prepare(
          `INSERT INTO synthetic_products
           (id, organization_id, name, sku, description, category, barcode, unit_price_in_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          organizationId,
          data.name,
          data.sku,
          data.description ?? null,
          data.category ?? null,
          data.barcode ?? null,
          data.unitPriceInCents
        );
      return (await this.findById(organizationId, id))!;
    },

    async update(organizationId, productId, data) {
      const current = await this.findById(organizationId, productId);
      if (!current) {
        return undefined;
      }

      const updated = {
        name: data.name ?? current.name,
        sku: data.sku ?? current.sku,
        unitPriceInCents: data.unitPriceInCents ?? current.unitPriceInCents,
        description: data.description ?? current.description,
        category: data.category ?? current.category,
        barcode: data.barcode ?? current.barcode,
      };
      database
        .prepare(
          `UPDATE synthetic_products
           SET name = ?, sku = ?, unit_price_in_cents = ?, description = ?,
               category = ?, barcode = ?, updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = ? AND id = ?`
        )
        .run(
          updated.name,
          updated.sku,
          updated.unitPriceInCents,
          updated.description,
          updated.category,
          updated.barcode,
          organizationId,
          productId
        );
      return this.findById(organizationId, productId);
    },

    async delete(organizationId, productId) {
      const existing = await this.findById(organizationId, productId);
      if (!existing) {
        return undefined;
      }
      database
        .prepare('DELETE FROM synthetic_products WHERE organization_id = ? AND id = ?')
        .run(organizationId, productId);
      return existing;
    },
  };
}

describe('tenant product repository contract', () => {
  it('lists, creates, fetches, updates, and deletes only within the supplied organization scope', async () => {
    const database = new Database(':memory:');
    try {
      const repository = createTenantProductRepository(createSyntheticProductStore(database));
      const orgA = context('org-a', 'user-a');
      const orgB = context('org-b', 'user-b');
      const productA = await repository.create(orgA, {
        name: 'A product',
        sku: 'A-1',
        unitPriceInCents: 125,
      });
      const productB = await repository.create(orgB, {
        name: 'B product',
        sku: 'B-1',
        unitPriceInCents: 250,
      });

      assert.deepEqual(
        (await repository.findAll(orgA)).map((product) => product.id),
        [productA.id]
      );
      assert.deepEqual(
        (await repository.findAll(orgB)).map((product) => product.id),
        [productB.id]
      );
      assert.equal(await repository.findById(orgB, productA.id), undefined);
      assert.equal(
        await repository.update(orgB, productA.id, { name: 'forged update' }),
        undefined
      );
      assert.equal(await repository.delete(orgB, productA.id), undefined);
      assert.equal((await repository.findById(orgA, productA.id))?.name, 'A product');

      assert.equal(
        (await repository.update(orgA, productA.id, { name: 'Updated product' }))?.name,
        'Updated product'
      );
      assert.equal((await repository.delete(orgA, productA.id))?.id, productA.id);
      assert.deepEqual(await repository.findAll(orgA), []);
      assert.equal((await repository.findById(orgB, productB.id))?.name, 'B product');
    } finally {
      database.close();
    }
  });

  it('rejects missing or malformed context and product identifiers', async () => {
    const database = new Database(':memory:');
    try {
      const repository = createTenantProductRepository(createSyntheticProductStore(database));

      assert.throws(() => repository.findAll(context('  ', 'user-a')), /Too small/);
      assert.throws(() => repository.findById(context('org-a', 'user-a'), ''), /Too small/);
      assert.throws(
        () =>
          repository.create(context('org-a', 'user-a'), {
            name: '',
            sku: 'SKU-1',
            unitPriceInCents: 10,
          }),
        /Name must not be empty/
      );
    } finally {
      database.close();
    }
  });

  it('does not allow client-supplied ownership fields to cross the repository boundary', async () => {
    const database = new Database(':memory:');
    try {
      const repository = createTenantProductRepository(createSyntheticProductStore(database));
      const product = await repository.create(context('org-a', 'user-a'), {
        name: 'Owned by context',
        sku: 'ORG-A-1',
        unitPriceInCents: 40,
        organizationId: 'org-b',
      });

      await repository.update(context('org-a', 'user-a'), product.id, {
        name: 'Still owned by context',
        organizationId: 'org-b',
      });
      assert.equal(
        (await repository.findById(context('org-a', 'user-a'), product.id))?.name,
        'Still owned by context'
      );
      assert.equal(await repository.findById(context('org-b', 'user-b'), product.id), undefined);
    } finally {
      database.close();
    }
  });
});
