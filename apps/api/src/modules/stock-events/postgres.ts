import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError, NotFoundError } from '../../utils/errors';
import type { CreateStockEventInput } from './schema';

export function createPostgresStockEventsService(database: PostgresDb = db) {
  async function list(organizationId: string, productId?: string, eventId?: string) {
    const conditions = [eq(schema.stockEvents.organizationId, organizationId)];
    if (productId) conditions.push(eq(schema.stockEvents.productId, productId));
    if (eventId) conditions.push(eq(schema.stockEvents.id, eventId));
    return database.select().from(schema.stockEvents)
      .where(and(...conditions))
      .orderBy(desc(schema.stockEvents.createdAt), asc(schema.stockEvents.id));
  }

  return {
    list: (organizationId: string) => list(organizationId),
    listByProductId: (organizationId: string, productId: string) => list(organizationId, productId),
    findById: async (organizationId: string, eventId: string) => (await list(organizationId, undefined, eventId))[0],
    async create(organizationId: string, input: CreateStockEventInput) {
      return database.transaction(async (tx) => {
        const [stock] = await tx.select().from(schema.inventory).where(and(
          eq(schema.inventory.organizationId, organizationId),
          eq(schema.inventory.productId, input.productId),
        )).for('update');
        if (!stock) throw new NotFoundError(`Inventory for product '${input.productId}' not found`);

        const nextQuantity = input.eventType === 'STOCK_IN'
          ? stock.quantity + input.quantity
          : stock.quantity - input.quantity;
        if (!Number.isSafeInteger(nextQuantity) || nextQuantity > 2_147_483_647) {
          throw new ConflictError('Inventory quantity is outside the supported range');
        }
        if (nextQuantity < stock.reservedQuantity) {
          throw new ConflictError(`Insufficient stock. Available: ${stock.quantity - stock.reservedQuantity}, requested deduction: ${input.quantity}`);
        }

        const [updated] = await tx.update(schema.inventory)
          .set({ quantity: nextQuantity, updatedAt: new Date() })
          .where(eq(schema.inventory.id, stock.id)).returning({ id: schema.inventory.id });
        if (!updated) throw new ConflictError('Inventory could not be updated');

        const [event] = await tx.insert(schema.stockEvents).values({
          organizationId,
          productId: input.productId,
          eventType: input.eventType,
          quantity: input.quantity,
          reason: input.reason ?? null,
        }).returning();
        if (!event) throw new ConflictError('Stock event could not be created');
        return event;
      });
    },
  };
}

export type PostgresStockEventsService = ReturnType<typeof createPostgresStockEventsService>;
