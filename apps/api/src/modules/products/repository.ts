import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { products, type NewProduct, type Product } from '../../db/schema';

export async function findAll(): Promise<Product[]> {
  return db.select().from(products);
}

export async function findById(id: string): Promise<Product | undefined> {
  const [product] = await db.select().from(products).where(eq(products.id, id));
  return product;
}

export async function findByIdForOrganization(
  id: string,
  organizationId: string
): Promise<Product | undefined> {
  const [product] = await db
    .select()
    .from(products)
    .where(and(eq(products.id, id), eq(products.organizationId, organizationId)));
  return product;
}

export async function findBySku(sku: string): Promise<Product | undefined> {
  const [product] = await db.select().from(products).where(eq(products.sku, sku));
  return product;
}

export async function findByBarcode(barcode: string): Promise<Product | undefined> {
  const [product] = await db.select().from(products).where(eq(products.barcode, barcode));
  return product;
}

export async function create(data: NewProduct): Promise<Product> {
  const [product] = await db.insert(products).values(data).returning();
  return product;
}

export async function update(id: string, data: Partial<NewProduct>): Promise<Product | undefined> {
  const [product] = await db.update(products).set(data).where(eq(products.id, id)).returning();
  return product;
}

export async function deleteProduct(id: string): Promise<Product | undefined> {
  const [product] = await db.delete(products).where(eq(products.id, id)).returning();
  return product;
}

export { deleteProduct as delete };
