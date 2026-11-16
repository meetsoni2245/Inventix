import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import type { CreateReturnInput, UpdateReturnInput } from './schema';

type ReturnStatus = 'pending' | 'approved' | 'rejected' | 'received';
const transitions: Record<ReturnStatus, readonly ReturnStatus[]> = {
  pending: ['pending', 'approved', 'rejected'],
  approved: ['approved', 'received'],
  rejected: ['rejected'],
  received: ['received'],
};
function iso(value: Date): string { return value.toISOString(); }
function lines(input: CreateReturnInput) {
  return 'items' in input ? input.items : [{ productId: input.productId, quantity: input.quantity }];
}
function toRecord(row: typeof schema.returns.$inferSelect) {
  return { ...row, returnedAt: iso(row.returnedAt), createdAt: iso(row.createdAt) };
}

export function createPostgresReturnsService(database: PostgresDb = db) {
  async function soldQuantity(organizationId: string, productId: string, tx: PostgresDb) {
    const [row] = await tx.select({ quantity: sql<string>`coalesce(sum(${schema.saleItems.quantity}), 0)` })
      .from(schema.saleItems).where(and(
        eq(schema.saleItems.organizationId, organizationId), eq(schema.saleItems.productId, productId),
      ));
    return Number(row?.quantity ?? 0);
  }
  async function returnedQuantity(organizationId: string, productId: string, tx: PostgresDb, excludingId?: string) {
    const predicates = [eq(schema.returns.organizationId, organizationId), eq(schema.returns.productId, productId), ne(schema.returns.status, 'rejected')];
    if (excludingId) predicates.push(ne(schema.returns.id, excludingId));
    const [row] = await tx.select({ quantity: sql<string>`coalesce(sum(${schema.returns.quantity}), 0)` })
      .from(schema.returns).where(and(...predicates));
    return Number(row?.quantity ?? 0);
  }
  async function lockInventory(organizationId: string, productId: string, tx: PostgresDb) {
    const [row] = await tx.select().from(schema.inventory).where(and(
      eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.productId, productId),
    )).for('update');
    if (!row) throw new NotFoundError(`Inventory for product '${productId}' not found`);
    return row;
  }

  return {
    async list(organizationId: string) {
      const rows = await database.select().from(schema.returns).where(eq(schema.returns.organizationId, organizationId));
      return rows.map(toRecord);
    },
    async listByProductId(organizationId: string, productId: string) {
      const rows = await database.select().from(schema.returns).where(and(
        eq(schema.returns.organizationId, organizationId), eq(schema.returns.productId, productId),
      ));
      return rows.map(toRecord);
    },
    async findById(organizationId: string, id: string) {
      const [row] = await database.select().from(schema.returns).where(and(
        eq(schema.returns.organizationId, organizationId), eq(schema.returns.id, id),
      ));
      return row ? toRecord(row) : undefined;
    },
    async create(organizationId: string, input: CreateReturnInput) {
      if (input.status !== undefined && input.status !== 'pending') throw new ConflictError('Returns must be created with pending status');
      const returnedAt = input.returnedAt ? new Date(input.returnedAt) : undefined;
      if (returnedAt && !Number.isFinite(returnedAt.getTime())) throw new BadRequestError('returnedAt must be a valid date');
      const items = [...lines(input)].sort((a, b) => a.productId.localeCompare(b.productId));
      return database.transaction(async (tx) => {
        const result = [];
        for (const item of items) {
          const [product] = await tx.select({ id: schema.products.id }).from(schema.products).where(and(
            eq(schema.products.id, item.productId), eq(schema.products.organizationId, organizationId),
          ));
          if (!product) throw new NotFoundError(`Product with ID '${item.productId}' not found`);
          await lockInventory(organizationId, item.productId, tx);
          const eligible = await soldQuantity(organizationId, item.productId, tx) - await returnedQuantity(organizationId, item.productId, tx);
          if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > eligible) {
            throw new ConflictError(`Return quantity exceeds eligible sold quantity for product '${item.productId}'`);
          }
          const [row] = await tx.insert(schema.returns).values({
            organizationId, productId: item.productId, quantity: item.quantity,
            reason: input.reason ?? null, status: 'pending', ...(returnedAt && { returnedAt }),
          }).returning();
          if (!row) throw new ConflictError('Return could not be created');
          result.push(toRecord(row));
        }
        return result;
      });
    },
    async update(organizationId: string, id: string, input: UpdateReturnInput) {
      return database.transaction(async (tx) => {
        const [record] = await tx.select().from(schema.returns).where(and(
          eq(schema.returns.organizationId, organizationId), eq(schema.returns.id, id),
        )).for('update');
        if (!record) throw new NotFoundError(`Return with ID '${id}' not found`);
        if (input.status && !transitions[record.status as ReturnStatus].includes(input.status)) {
          throw new ConflictError(`Cannot change return status from '${record.status}' to '${input.status}'`);
        }
        if (record.status === 'received' && Object.keys(input).length > 0) throw new ConflictError('A received return cannot be changed');
        if (input.returnedAt && !Number.isFinite(new Date(input.returnedAt).getTime())) throw new BadRequestError('returnedAt must be a valid date');
        const inventory = await lockInventory(organizationId, record.productId, tx);
        const effectiveQuantity = input.quantity ?? record.quantity;
        if (!Number.isSafeInteger(effectiveQuantity) || effectiveQuantity > 2_147_483_647) throw new BadRequestError('Return quantity is outside the supported range');
        if (input.quantity !== undefined && input.quantity !== record.quantity) {
          const eligible = await soldQuantity(organizationId, record.productId, tx) - await returnedQuantity(organizationId, record.productId, tx, record.id);
          if (input.quantity > eligible) throw new ConflictError('Return quantity exceeds eligible sold quantity');
        }
        if (input.status === 'received') {
          if (record.status !== 'approved') throw new ConflictError('A return must be approved before it is received');
          const nextQuantity = inventory.quantity + effectiveQuantity;
          if (!Number.isSafeInteger(nextQuantity) || nextQuantity > 2_147_483_647) throw new BadRequestError('Inventory quantity is outside the supported range');
          await tx.update(schema.inventory).set({ quantity: nextQuantity, updatedAt: new Date() }).where(eq(schema.inventory.id, inventory.id));
          await tx.insert(schema.stockEvents).values({
            organizationId, productId: record.productId, eventType: 'RETURN', quantity: effectiveQuantity,
            reason: input.reason ?? record.reason ?? 'Approved customer return received',
          });
        }
        const updates = {
          ...(input.quantity !== undefined && { quantity: input.quantity }),
          ...(input.reason !== undefined && { reason: input.reason }),
          ...(input.status !== undefined && { status: input.status }),
          ...(input.returnedAt !== undefined && { returnedAt: new Date(input.returnedAt) }),
        };
        const [updated] = await tx.update(schema.returns).set(updates).where(and(
          eq(schema.returns.organizationId, organizationId), eq(schema.returns.id, id),
        )).returning();
        if (!updated) throw new NotFoundError(`Return with ID '${id}' not found`);
        return toRecord(updated);
      });
    },
    async remove(organizationId: string, id: string) {
      const [record] = await database.select().from(schema.returns).where(and(
        eq(schema.returns.organizationId, organizationId), eq(schema.returns.id, id),
      ));
      if (!record) throw new NotFoundError(`Return with ID '${id}' not found`);
      if (record.status === 'received') throw new ConflictError('A received return cannot be deleted');
      const [deleted] = await database.delete(schema.returns).where(and(
        eq(schema.returns.organizationId, organizationId), eq(schema.returns.id, id),
      )).returning();
      if (!deleted) throw new NotFoundError(`Return with ID '${id}' not found`);
      return toRecord(deleted);
    },
  };
}

export type PostgresReturnsService = ReturnType<typeof createPostgresReturnsService>;
