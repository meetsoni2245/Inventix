import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { suppliers, type NewSupplier, type Supplier } from '../../db/schema';

export async function findAll(): Promise<Supplier[]> {
  return db.select().from(suppliers);
}

export async function findById(id: string): Promise<Supplier | undefined> {
  const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, id));

  return supplier;
}

export async function create(data: NewSupplier): Promise<Supplier> {
  const [supplier] = await db.insert(suppliers).values(data).returning();
  return supplier;
}

export async function update(
  id: string,
  data: Partial<NewSupplier>
): Promise<Supplier | undefined> {
  const [supplier] = await db.update(suppliers).set(data).where(eq(suppliers.id, id)).returning();

  return supplier;
}

export async function deleteSupplier(id: string): Promise<Supplier | undefined> {
  const [supplier] = await db.delete(suppliers).where(eq(suppliers.id, id)).returning();

  return supplier;
}

export { deleteSupplier as delete };
