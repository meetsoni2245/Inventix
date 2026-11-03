// TODO: Inventory repository
import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { inventory, products, type Inventory, type NewInventory } from '../../db/schema';

export async function findAll(): Promise<Inventory[]> {
  return db.select().from(inventory);
}

export async function findById(id: string): Promise<Inventory | undefined> {
  const [item] = await db.select().from(inventory).where(eq(inventory.id, id));

  return item;
}

export async function findByProductId(productId: string): Promise<Inventory | undefined> {
  const [item] = await db.select().from(inventory).where(eq(inventory.productId, productId));

  return item;
}

export async function findByProductIdForOrganization(
  productId: string,
  organizationId: string
): Promise<Inventory | undefined> {
  const [row] = await db
    .select({ inventory })
    .from(inventory)
    .innerJoin(products, eq(inventory.productId, products.id))
    .where(and(eq(inventory.productId, productId), eq(products.organizationId, organizationId)));

  return row?.inventory;
}

export async function create(data: NewInventory): Promise<Inventory> {
  const [item] = await db.insert(inventory).values(data).returning();
  return item;
}

export async function update(
  id: string,
  data: Partial<NewInventory>
): Promise<Inventory | undefined> {
  const [item] = await db.update(inventory).set(data).where(eq(inventory.id, id)).returning();

  return item;
}

export async function deleteInventory(id: string): Promise<Inventory | undefined> {
  const [item] = await db.delete(inventory).where(eq(inventory.id, id)).returning();

  return item;
}

export { deleteInventory as delete };
