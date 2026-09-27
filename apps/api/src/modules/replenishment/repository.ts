// TODO: Replenishment repository
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import {
    replenishments,
    type Replenishment,
    type NewReplenishment,
} from '../../db/schema';

export async function findAll(): Promise<Replenishment[]> {
    return db.select().from(replenishments);
}

export async function findById(
    id: string
): Promise<Replenishment | undefined> {
    const [replenishment] = await db
        .select()
        .from(replenishments)
        .where(eq(replenishments.id, id));

    return replenishment;
}

export async function findByProductId(
    productId: string
): Promise<Replenishment[]> {
    return db
        .select()
        .from(replenishments)
        .where(eq(replenishments.productId, productId));
}

export async function create(
    data: NewReplenishment
): Promise<Replenishment> {
    const [replenishment] = await db
        .insert(replenishments)
        .values(data)
        .returning();

    return replenishment;
}

export async function update(
    id: string,
    data: Partial<NewReplenishment>
): Promise<Replenishment | undefined> {
    const [replenishment] = await db
        .update(replenishments)
        .set(data)
        .where(eq(replenishments.id, id))
        .returning();

    return replenishment;
}

export async function deleteReplenishment(
    id: string
): Promise<Replenishment | undefined> {
    const [replenishment] = await db
        .delete(replenishments)
        .where(eq(replenishments.id, id))
        .returning();

    return replenishment;
}

export { deleteReplenishment as delete };