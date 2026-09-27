// TODO: Sales repository
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { sales, type NewSale, type Sale } from '../../db/schema';

export async function findAll(): Promise<Sale[]> {
  return db.select().from(sales);
}

export async function findById(id: string): Promise<Sale | undefined> {
  const [sale] = await db.select().from(sales).where(eq(sales.id, id));

  return sale;
}

export async function findByProductId(productId: string): Promise<Sale[]> {
  return db.select().from(sales).where(eq(sales.productId, productId));
}

export async function create(data: NewSale): Promise<Sale> {
  const [sale] = await db.insert(sales).values(data).returning();
  return sale;
}
