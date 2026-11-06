import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { products, returns, type Return } from '../../db/schema';

export async function findAll(organizationId: string): Promise<Return[]> {
  const rows = await db.select({ returnRecord: returns }).from(returns)
    .innerJoin(products, eq(returns.productId, products.id))
    .where(eq(products.organizationId, organizationId));
  return rows.map(({ returnRecord }) => returnRecord);
}

export async function findById(id: string, organizationId: string): Promise<Return | undefined> {
  const [row] = await db.select({ returnRecord: returns }).from(returns)
    .innerJoin(products, eq(returns.productId, products.id))
    .where(and(eq(returns.id, id), eq(products.organizationId, organizationId)));
  return row?.returnRecord;
}

export async function findByProductId(productId: string, organizationId: string): Promise<Return[]> {
  const rows = await db.select({ returnRecord: returns }).from(returns)
    .innerJoin(products, eq(returns.productId, products.id))
    .where(and(eq(returns.productId, productId), eq(products.organizationId, organizationId)));
  return rows.map(({ returnRecord }) => returnRecord);
}
