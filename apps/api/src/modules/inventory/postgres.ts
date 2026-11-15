import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { resolveInventoryQuantities } from './stock-levels';
import type { CreateInventoryInput, UpdateInventoryInput } from './schema';

type InventoryRow = typeof schema.inventory.$inferSelect;
export type PostgresInventory = Omit<InventoryRow, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
};

function toInventory(row: InventoryRow): PostgresInventory {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isConstraint(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function mapInventoryError(error: unknown): never {
  if (isConstraint(error, '23505')) {
    throw new ConflictError('Inventory for this product already exists');
  }
  if (isConstraint(error, '23503')) {
    throw new ConflictError('Inventory references a record from another organization or a missing record');
  }
  if (isConstraint(error, '23514')) {
    throw new ConflictError('Inventory violates a quantity constraint');
  }
  throw error;
}

export function createPostgresInventoryService(database: PostgresDb = db) {
  async function findAll(organizationId: string): Promise<PostgresInventory[]> {
    const rows = await database
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.organizationId, organizationId))
      .orderBy(asc(schema.inventory.createdAt), asc(schema.inventory.id));
    return rows.map(toInventory);
  }

  async function findById(organizationId: string, id: string): Promise<PostgresInventory | undefined> {
    const [row] = await database
      .select()
      .from(schema.inventory)
      .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.id, id)));
    return row ? toInventory(row) : undefined;
  }

  async function findByProductId(organizationId: string, productId: string): Promise<PostgresInventory | undefined> {
    const [row] = await database
      .select()
      .from(schema.inventory)
      .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.productId, productId)));
    return row ? toInventory(row) : undefined;
  }

  async function create(organizationId: string, input: CreateInventoryInput): Promise<PostgresInventory> {
    resolveInventoryQuantities(
      { quantity: input.quantity, reservedQuantity: input.reservedQuantity },
      {}
    );

    try {
      return await database.transaction(async (tx) => {
        const [product] = await tx
          .select({ id: schema.products.id })
          .from(schema.products)
          .where(and(eq(schema.products.id, input.productId), eq(schema.products.organizationId, organizationId)));
        if (!product) throw new NotFoundError('Product not found');

        const [existing] = await tx
          .select({ id: schema.inventory.id })
          .from(schema.inventory)
          .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.productId, input.productId)));
        if (existing) throw new ConflictError('Inventory for this product already exists');

        const [row] = await tx
          .insert(schema.inventory)
          .values({
            organizationId,
            productId: input.productId,
            quantity: input.quantity,
            reservedQuantity: input.reservedQuantity,
            reorderLevel: input.reorderLevel,
          })
          .returning();
        if (!row) throw new Error('Created inventory could not be reloaded');

        if (input.quantity > 0) {
          await tx.insert(schema.stockEvents).values({
            organizationId,
            productId: input.productId,
            eventType: 'STOCK_IN',
            quantity: input.quantity,
            reason: 'Initial inventory quantity',
          });
        }
        return toInventory(row);
      });
    } catch (error) {
      return mapInventoryError(error);
    }
  }

  async function update(
    organizationId: string,
    id: string,
    input: UpdateInventoryInput
  ): Promise<PostgresInventory | undefined> {
    try {
      return await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.inventory)
          .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.id, id)))
          .for('update');
        if (!existing) return undefined;

        resolveInventoryQuantities(existing, input);
        const nextQuantity = input.quantity ?? existing.quantity;
        const updates: Partial<typeof schema.inventory.$inferInsert> = {};
        if (input.quantity !== undefined) updates.quantity = input.quantity;
        if (input.reservedQuantity !== undefined) updates.reservedQuantity = input.reservedQuantity;
        if (input.reorderLevel !== undefined) updates.reorderLevel = input.reorderLevel;
        if (Object.keys(updates).length === 0) return toInventory(existing);

        const [updated] = await tx
          .update(schema.inventory)
          .set({ ...updates, updatedAt: new Date() })
          .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.id, id)))
          .returning();
        if (!updated) return undefined;

        const quantityDelta = nextQuantity - existing.quantity;
        if (quantityDelta !== 0) {
          await tx.insert(schema.stockEvents).values({
            organizationId,
            productId: existing.productId,
            eventType: quantityDelta > 0 ? 'STOCK_IN' : 'STOCK_OUT',
            quantity: Math.abs(quantityDelta),
            reason: 'Inventory quantity adjusted',
          });
        }
        return toInventory(updated);
      });
    } catch (error) {
      return mapInventoryError(error);
    }
  }

  async function remove(organizationId: string, id: string): Promise<PostgresInventory | undefined> {
    try {
      const [row] = await database
        .delete(schema.inventory)
        .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.id, id)))
        .returning();
      return row ? toInventory(row) : undefined;
    } catch (error) {
      return mapInventoryError(error);
    }
  }

  return { findAll, findById, findByProductId, create, update, remove };
}

export type PostgresInventoryService = ReturnType<typeof createPostgresInventoryService>;
