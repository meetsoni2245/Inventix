// TODO: Stock-events repository
import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { products, stockEvents, type NewStockEvent, type StockEvent } from '../../db/schema';

export async function findAll(): Promise<StockEvent[]> {
  return db.select().from(stockEvents);
}

export async function findById(id: string): Promise<StockEvent | undefined> {
  const [event] = await db.select().from(stockEvents).where(eq(stockEvents.id, id));

  return event;
}

export async function findByProductId(productId: string): Promise<StockEvent[]> {
  return db.select().from(stockEvents).where(eq(stockEvents.productId, productId));
}

export async function findByProductIdForOrganization(
  productId: string,
  organizationId: string
): Promise<StockEvent[]> {
  const rows = await db
    .select({ stockEvent: stockEvents })
    .from(stockEvents)
    .innerJoin(products, eq(stockEvents.productId, products.id))
    .where(and(eq(stockEvents.productId, productId), eq(products.organizationId, organizationId)));

  return rows.map(({ stockEvent }) => stockEvent);
}

export async function create(data: NewStockEvent): Promise<StockEvent> {
  const [event] = await db.insert(stockEvents).values(data).returning();
  return event;
}
