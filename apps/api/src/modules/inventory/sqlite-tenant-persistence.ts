import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Inventory } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { resolveInventoryQuantities } from './stock-levels';
import type { CreateInventoryInput, UpdateInventoryInput } from './schema';

type InventoryRow = {
  id: string;
  productId: string;
  quantity: number;
  reservedQuantity: number;
  reorderLevel: number;
  createdAt: string;
  updatedAt: string;
};

const inventoryColumns = `
  inventory.id,
  inventory.product_id AS productId,
  inventory.quantity,
  inventory.reserved_quantity AS reservedQuantity,
  inventory.reorder_level AS reorderLevel,
  inventory.created_at AS createdAt,
  inventory.updated_at AS updatedAt
`;

const tenantScope = `
  EXISTS (
    SELECT 1
    FROM products
    WHERE products.id = inventory.product_id
      AND products.organization_id = ?
  )
`;

export function createSqliteTenantInventoryPersistence(database: Database.Database) {
  function findAll(organizationId: string): Inventory[] {
    return database
      .prepare<[string], InventoryRow>(
        `SELECT ${inventoryColumns}
         FROM inventory
         WHERE ${tenantScope}`
      )
      .all(organizationId) as Inventory[];
  }

  function findById(organizationId: string, id: string): Inventory | undefined {
    return database
      .prepare<[string, string], InventoryRow>(
        `SELECT ${inventoryColumns}
         FROM inventory
         WHERE inventory.id = ? AND ${tenantScope}`
      )
      .get(id, organizationId) as Inventory | undefined;
  }

  function findByProductId(organizationId: string, productId: string): Inventory | undefined {
    return database
      .prepare<[string, string], InventoryRow>(
        `SELECT ${inventoryColumns}
         FROM inventory
         WHERE inventory.product_id = ? AND ${tenantScope}`
      )
      .get(productId, organizationId) as Inventory | undefined;
  }

  function create(organizationId: string, input: CreateInventoryInput): Inventory {
    const transaction = database.transaction(() => {
      resolveInventoryQuantities(
        { quantity: input.quantity, reservedQuantity: input.reservedQuantity },
        {}
      );

      const product = database
        .prepare('SELECT id FROM products WHERE id = ? AND organization_id = ?')
        .get(input.productId, organizationId);
      if (!product) {
        throw new NotFoundError('Product not found');
      }

      const existing = database
        .prepare('SELECT id FROM inventory WHERE product_id = ?')
        .get(input.productId);
      if (existing) {
        throw new ConflictError('Inventory for this product already exists');
      }

      const id = randomUUID();
      database
        .prepare(
          `INSERT INTO inventory (id, product_id, quantity, reserved_quantity, reorder_level)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(id, input.productId, input.quantity, input.reservedQuantity, input.reorderLevel);
      if (input.quantity > 0) {
        database
          .prepare(
            `INSERT INTO stock_events (id, product_id, event_type, quantity, reason)
             VALUES (?, ?, 'STOCK_IN', ?, ?)`
          )
          .run(randomUUID(), input.productId, input.quantity, 'Initial inventory quantity');
      }

      const created = database
        .prepare<[string, string], InventoryRow>(
          `SELECT ${inventoryColumns}
           FROM inventory
           WHERE inventory.id = ? AND ${tenantScope}`
        )
        .get(id, organizationId);
      if (!created) {
        throw new Error('Created inventory could not be reloaded');
      }
      return created as Inventory;
    });

    return transaction.immediate() as Inventory;
  }

  function update(
    organizationId: string,
    id: string,
    input: UpdateInventoryInput
  ): Inventory | undefined {
    const transaction = database.transaction(() => {
      const existing = findById(organizationId, id);
      if (!existing) {
        return undefined;
      }

      resolveInventoryQuantities(existing, input);

      const updates: string[] = [];
      const values: number[] = [];
      if (input.quantity !== undefined) {
        updates.push('quantity = ?');
        values.push(input.quantity);
      }
      if (input.reservedQuantity !== undefined) {
        updates.push('reserved_quantity = ?');
        values.push(input.reservedQuantity);
      }
      if (input.reorderLevel !== undefined) {
        updates.push('reorder_level = ?');
        values.push(input.reorderLevel);
      }
      if (updates.length === 0) {
        return existing;
      }

      const result = database
        .prepare(
          `UPDATE inventory
           SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP
           WHERE inventory.id = ? AND ${tenantScope}`
        )
        .run(...values, id, organizationId);
      if (result.changes !== 1) {
        return undefined;
      }

      const nextQuantity = input.quantity ?? existing.quantity;
      const quantityDelta = nextQuantity - existing.quantity;
      if (quantityDelta !== 0) {
        database
          .prepare(
            `INSERT INTO stock_events (id, product_id, event_type, quantity, reason)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(
            randomUUID(),
            existing.productId,
            quantityDelta > 0 ? 'STOCK_IN' : 'STOCK_OUT',
            Math.abs(quantityDelta),
            'Inventory quantity adjusted'
          );
      }

      return findById(organizationId, id);
    });

    return transaction.immediate() as Inventory | undefined;
  }

  function remove(organizationId: string, id: string): Inventory | undefined {
    const transaction = database.transaction(() => {
      const item = findById(organizationId, id);
      if (!item) {
        return undefined;
      }
      const result = database
        .prepare(
          `DELETE FROM inventory
           WHERE inventory.id = ? AND ${tenantScope}`
        )
        .run(id, organizationId);
      return result.changes === 1 ? item : undefined;
    });

    return transaction.immediate() as Inventory | undefined;
  }

  return { findAll, findById, findByProductId, create, update, remove };
}
