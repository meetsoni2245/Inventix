import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError, NotFoundError } from '../../utils/errors';
import type { CreateReplenishmentInput, UpdateReplenishmentInput } from './schema';

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export function createPostgresReplenishmentService(database: PostgresDb = db) {
  return {
    async list(organizationId: string) {
      return database.select().from(schema.replenishments)
        .where(eq(schema.replenishments.organizationId, organizationId))
        .orderBy(asc(schema.replenishments.createdAt));
    },
    async listByProductId(organizationId: string, productId: string) {
      return database.select().from(schema.replenishments).where(and(
        eq(schema.replenishments.organizationId, organizationId),
        eq(schema.replenishments.productId, productId),
      )).orderBy(asc(schema.replenishments.createdAt));
    },
    async findById(organizationId: string, id: string) {
      const [row] = await database.select().from(schema.replenishments).where(and(
        eq(schema.replenishments.organizationId, organizationId), eq(schema.replenishments.id, id),
      ));
      return row;
    },
    async suggestions(organizationId: string) {
      const rows = await database.select({ product: schema.products, inventory: schema.inventory })
        .from(schema.inventory).innerJoin(schema.products, and(
          eq(schema.products.organizationId, schema.inventory.organizationId),
          eq(schema.products.id, schema.inventory.productId),
        )).where(eq(schema.inventory.organizationId, organizationId));
      return rows.filter(({ inventory }) => inventory.quantity - inventory.reservedQuantity <= inventory.reorderLevel)
        .map(({ product, inventory }) => ({
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          quantity: inventory.quantity,
          reservedQuantity: inventory.reservedQuantity,
          availableQuantity: inventory.quantity - inventory.reservedQuantity,
          reorderLevel: inventory.reorderLevel,
          suggestedQuantity: Math.max(1, inventory.reorderLevel * 2 - (inventory.quantity - inventory.reservedQuantity)),
        }));
    },
    async create(organizationId: string, input: CreateReplenishmentInput) {
      const [product] = await database.select({ id: schema.products.id }).from(schema.products).where(and(
        eq(schema.products.id, input.productId), eq(schema.products.organizationId, organizationId),
      ));
      if (!product) throw new NotFoundError(`Product with ID '${input.productId}' not found`);
      try {
        const [row] = await database.insert(schema.replenishments).values({
          organizationId, productId: input.productId,
          recommendedQuantity: input.recommendedQuantity,
          reason: input.reason ?? null,
          status: 'pending',
        }).returning();
        if (!row) throw new ConflictError('Replenishment could not be created');
        return row;
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictError('A pending replenishment already exists for this product');
        throw error;
      }
    },
    async update(organizationId: string, id: string, input: UpdateReplenishmentInput) {
      const [row] = await database.update(schema.replenishments)
        .set({ ...input, updatedAt: new Date() })
        .where(and(eq(schema.replenishments.organizationId, organizationId), eq(schema.replenishments.id, id)))
        .returning();
      if (!row) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
      return row;
    },
    async remove(organizationId: string, id: string) {
      const [row] = await database.delete(schema.replenishments).where(and(
        eq(schema.replenishments.organizationId, organizationId), eq(schema.replenishments.id, id),
      )).returning();
      if (!row) throw new NotFoundError(`Replenishment with ID '${id}' not found`);
      return row;
    },
  };
}

export type PostgresReplenishmentService = ReturnType<typeof createPostgresReplenishmentService>;
