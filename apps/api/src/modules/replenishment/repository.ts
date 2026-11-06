import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { inventory, products, replenishments, type NewReplenishment, type Replenishment } from '../../db/schema';

export async function findAll(organizationId: string): Promise<Replenishment[]> {
  const rows = await db.select({ replenishment: replenishments }).from(replenishments)
    .innerJoin(products, eq(replenishments.productId, products.id))
    .where(eq(products.organizationId, organizationId));
  return rows.map(({ replenishment }) => replenishment);
}

export async function findById(id: string, organizationId: string): Promise<Replenishment | undefined> {
  const [row] = await db.select({ replenishment: replenishments }).from(replenishments)
    .innerJoin(products, eq(replenishments.productId, products.id))
    .where(and(eq(replenishments.id, id), eq(products.organizationId, organizationId)));
  return row?.replenishment;
}

export async function findByProductId(productId: string, organizationId: string): Promise<Replenishment[]> {
  const rows = await db.select({ replenishment: replenishments }).from(replenishments)
    .innerJoin(products, eq(replenishments.productId, products.id))
    .where(and(eq(replenishments.productId, productId), eq(products.organizationId, organizationId)));
  return rows.map(({ replenishment }) => replenishment);
}

export async function findLowStock(organizationId: string) {
  const rows = await db.select({ product: products, inventory }).from(inventory)
    .innerJoin(products, eq(inventory.productId, products.id))
    .where(eq(products.organizationId, organizationId));
  return rows
    .filter(({ inventory: item }) => item.quantity - item.reservedQuantity <= item.reorderLevel)
    .map(({ product, inventory: item }) => ({
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      quantity: item.quantity,
      reservedQuantity: item.reservedQuantity,
      availableQuantity: item.quantity - item.reservedQuantity,
      reorderLevel: item.reorderLevel,
      suggestedQuantity: Math.max(1, item.reorderLevel * 2 - (item.quantity - item.reservedQuantity)),
    }));
}

export async function create(data: NewReplenishment): Promise<Replenishment> {
  const [row] = await db.insert(replenishments).values(data).returning();
  return row;
}

export async function update(id: string, data: Partial<NewReplenishment>): Promise<Replenishment | undefined> {
  const [row] = await db.update(replenishments).set(data).where(eq(replenishments.id, id)).returning();
  return row;
}

export async function deleteReplenishment(id: string): Promise<Replenishment | undefined> {
  const [row] = await db.delete(replenishments).where(eq(replenishments.id, id)).returning();
  return row;
}

export { deleteReplenishment as delete };
