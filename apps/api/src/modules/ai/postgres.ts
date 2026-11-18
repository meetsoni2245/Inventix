import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { NotFoundError } from '../../utils/errors';
import { callAiService } from '../../utils/ai-client';
import { buildForecastAiPayload } from './forecast-payload';
import type { ForecastRequestInput, ReplenishmentRequestInput, StockoutRequestInput } from './schema';

export function createPostgresAiService(database: PostgresDb = db) {
  async function loadContext(productId: string, organizationId: string) {
    const [product] = await database.select({ id: schema.products.id }).from(schema.products).where(and(
      eq(schema.products.id, productId), eq(schema.products.organizationId, organizationId),
    ));
    if (!product) throw new NotFoundError(`Product with ID '${productId}' not found`);
    const [sales, events, inventoryRows] = await Promise.all([
      database.select({
        id: schema.saleItems.id,
        transactionId: schema.saleItems.transactionId,
        productId: schema.saleItems.productId,
        quantity: schema.saleItems.quantity,
        soldAt: schema.saleTransactions.soldAt,
        unitPriceInCents: schema.saleItems.unitPriceInMinorUnits,
        totalPriceInCents: schema.saleItems.totalPriceInMinorUnits,
      }).from(schema.saleItems).innerJoin(schema.saleTransactions, and(
        eq(schema.saleTransactions.id, schema.saleItems.transactionId),
        eq(schema.saleTransactions.organizationId, schema.saleItems.organizationId),
      )).where(and(eq(schema.saleItems.organizationId, organizationId), eq(schema.saleItems.productId, productId)))
        .orderBy(asc(schema.saleTransactions.soldAt)),
      database.select({
        id: schema.stockEvents.id,
        productId: schema.stockEvents.productId,
        eventType: schema.stockEvents.eventType,
        quantity: schema.stockEvents.quantity,
        createdAt: schema.stockEvents.createdAt,
      }).from(schema.stockEvents).where(and(
        eq(schema.stockEvents.organizationId, organizationId), eq(schema.stockEvents.productId, productId),
      )).orderBy(asc(schema.stockEvents.createdAt)),
      database.select().from(schema.inventory).where(and(
        eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.productId, productId),
      )),
    ]);
    const inventory = inventoryRows[0];
    return {
      sales: sales.map((sale) => ({ ...sale, soldAt: sale.soldAt.toISOString() })),
      stockEvents: events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
      inventorySnapshots: inventory ? [{
        productId: inventory.productId,
        quantity: inventory.quantity,
        reservedQuantity: inventory.reservedQuantity,
        reorderLevel: inventory.reorderLevel,
      }] : [],
    };
  }

  return {
    async forecast(productId: string, organizationId: string, input: ForecastRequestInput) {
      const { sales, stockEvents } = await loadContext(productId, organizationId);
      return callAiService({
        path: '/forecast',
        organizationId,
        body: buildForecastAiPayload(sales, input, stockEvents),
      });
    },
    async stockout(productId: string, organizationId: string, input: StockoutRequestInput) {
      const context = await loadContext(productId, organizationId);
      return callAiService({ path: '/stockout', organizationId, body: {
        ...context, baselineWindowDays: input.baselineWindowDays ?? 14,
      } });
    },
    async replenishment(productId: string, organizationId: string, input: ReplenishmentRequestInput) {
      const context = await loadContext(productId, organizationId);
      return callAiService({ path: '/replenishment', organizationId, body: {
        ...context,
        planningHorizonDays: input.planningHorizonDays ?? 7,
        leadTimeDays: input.leadTimeDays ?? 3,
        safetyStockDays: input.safetyStockDays ?? 2,
        baselineWindowDays: input.baselineWindowDays ?? 14,
      } });
    },
  };
}

export type PostgresAiService = ReturnType<typeof createPostgresAiService>;
