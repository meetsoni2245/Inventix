import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { returns, type NewReturn, type Return } from '../../db/schema';

export async function findAll(): Promise<Return[]> {
  return db.select().from(returns);
}

export async function findById(id: string): Promise<Return | undefined> {
  const [returnRecord] = await db.select().from(returns).where(eq(returns.id, id));

  return returnRecord;
}

export async function findByProductId(productId: string): Promise<Return[]> {
  return db.select().from(returns).where(eq(returns.productId, productId));
}

export async function create(data: NewReturn): Promise<Return> {
  const [returnRecord] = await db.insert(returns).values(data).returning();

  return returnRecord;
}

export async function update(id: string, data: Partial<NewReturn>): Promise<Return | undefined> {
  const [returnRecord] = await db.update(returns).set(data).where(eq(returns.id, id)).returning();

  return returnRecord;
}

export async function deleteReturn(id: string): Promise<Return | undefined> {
  const [returnRecord] = await db.delete(returns).where(eq(returns.id, id)).returning();

  return returnRecord;
}

export { deleteReturn as delete };
