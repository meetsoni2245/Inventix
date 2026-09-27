// TODO: Purchase-orders repository
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { purchaseOrders, type NewPurchaseOrder, type PurchaseOrder } from '../../db/schema';

export async function findAll(): Promise<PurchaseOrder[]> {
  return db.select().from(purchaseOrders);
}

export async function findById(id: string): Promise<PurchaseOrder | undefined> {
  const [purchaseOrder] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id));

  return purchaseOrder;
}

export async function findBySupplierId(supplierId: string): Promise<PurchaseOrder[]> {
  return db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, supplierId));
}

export async function findByProductId(productId: string): Promise<PurchaseOrder[]> {
  return db.select().from(purchaseOrders).where(eq(purchaseOrders.productId, productId));
}

export async function create(data: NewPurchaseOrder): Promise<PurchaseOrder> {
  const [purchaseOrder] = await db.insert(purchaseOrders).values(data).returning();

  return purchaseOrder;
}

export async function update(
  id: string,
  data: Partial<NewPurchaseOrder>
): Promise<PurchaseOrder | undefined> {
  const [purchaseOrder] = await db
    .update(purchaseOrders)
    .set(data)
    .where(eq(purchaseOrders.id, id))
    .returning();

  return purchaseOrder;
}

export async function deletePurchaseOrder(id: string): Promise<PurchaseOrder | undefined> {
  const [purchaseOrder] = await db
    .delete(purchaseOrders)
    .where(eq(purchaseOrders.id, id))
    .returning();

  return purchaseOrder;
}

export { deletePurchaseOrder as delete };
