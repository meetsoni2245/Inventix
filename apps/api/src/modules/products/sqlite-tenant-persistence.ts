import type Database from 'better-sqlite3';
import type { Product } from '../../db/schema';
import { isSqliteConstraintError } from '../../utils/errors';
import { ConflictError } from '../../utils/errors';
import type { OrganizationProductPersistence } from './tenant-repository';

const productColumns = `
  id, organization_id AS organizationId, name, sku, description, category, barcode,
  unit_price_in_cents AS unitPriceInCents,
  created_at AS createdAt, updated_at AS updatedAt`;

function mapConstraintError(error: unknown): never {
  if (isSqliteConstraintError(error)) {
    throw new ConflictError('Product conflicts with an existing product or related record');
  }
  throw error;
}

export function createSqliteTenantProductPersistence(
  database: Database.Database
): OrganizationProductPersistence {
  return {
    async findAll(organizationId) {
      return database
        .prepare(
          `SELECT ${productColumns} FROM products
           WHERE organization_id = ? ORDER BY created_at, id`
        )
        .all(organizationId) as Product[];
    },

    async findById(organizationId, productId) {
      return database
        .prepare(
          `SELECT ${productColumns} FROM products
           WHERE organization_id = ? AND id = ?`
        )
        .get(organizationId, productId) as Product | undefined;
    },

    async findBySku(organizationId, sku) {
      return database
        .prepare(
          `SELECT ${productColumns} FROM products
           WHERE organization_id = ? AND sku = ?`
        )
        .get(organizationId, sku) as Product | undefined;
    },

    async findByBarcode(organizationId, barcode) {
      return database
        .prepare(
          `SELECT ${productColumns} FROM products
           WHERE organization_id = ? AND barcode = ?`
        )
        .get(organizationId, barcode) as Product | undefined;
    },

    async create(organizationId, data) {
      const createProduct = database.transaction(() => {
        const id = crypto.randomUUID();
        database
          .prepare(
            `INSERT INTO products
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
        database
          .prepare(
            `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
             VALUES (?, ?, 0, 0, 0)`
          )
          .run(crypto.randomUUID(), id);
        const product = database
          .prepare(
            `SELECT ${productColumns} FROM products
             WHERE organization_id = ? AND id = ?`
          )
          .get(organizationId, id) as Product | undefined;
        if (!product) {
          throw new Error('Created product could not be reloaded');
        }
        return product;
      });

      try {
        return createProduct.immediate();
      } catch (error) {
        return mapConstraintError(error);
      }
    },

    async update(organizationId, productId, data) {
      const fields = [
        ['name', 'name'],
        ['sku', 'sku'],
        ['description', 'description'],
        ['category', 'category'],
        ['barcode', 'barcode'],
        ['unitPriceInCents', 'unit_price_in_cents'],
      ] as const;
      const assignments: string[] = [];
      const values: Array<string | number | null> = [];
      for (const [field, column] of fields) {
        const value = data[field];
        if (value !== undefined) {
          assignments.push(`${column} = ?`);
          values.push(value);
        }
      }

      if (assignments.length === 0) {
        return this.findById(organizationId, productId);
      }

      try {
        const result = database
          .prepare(
            `UPDATE products
             SET ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP
             WHERE organization_id = ? AND id = ?`
          )
          .run(...values, organizationId, productId);
        if (result.changes === 0) {
          return undefined;
        }
      } catch (error) {
        return mapConstraintError(error);
      }
      return this.findById(organizationId, productId);
    },

    async delete(organizationId, productId) {
      const transaction = database.transaction(() => {
        const existing = database
          .prepare(
            `SELECT ${productColumns} FROM products
             WHERE organization_id = ? AND id = ?`
          )
          .get(organizationId, productId) as Product | undefined;
        if (!existing) {
          return undefined;
        }

        database
          .prepare(
            `DELETE FROM inventory
             WHERE product_id = ?
               AND EXISTS (
                 SELECT 1 FROM products
                  WHERE products.id = inventory.product_id
                    AND products.organization_id = ?
               )`
          )
          .run(productId, organizationId);

        database
          .prepare('DELETE FROM products WHERE organization_id = ? AND id = ?')
          .run(organizationId, productId);
        return existing;
      });

      try {
        return transaction.immediate();
      } catch (error) {
        return mapConstraintError(error);
      }
    },
  };
}
