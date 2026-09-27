// TODO: Forecasts repository
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import {
    forecasts,
    type Forecast,
    type NewForecast,
} from '../../db/schema';

export async function findAll(): Promise<Forecast[]> {
    return db.select().from(forecasts);
}

export async function findById(
    id: string
): Promise<Forecast | undefined> {
    const [forecast] = await db
        .select()
        .from(forecasts)
        .where(eq(forecasts.id, id));

    return forecast;
}

export async function findByProductId(
    productId: string
): Promise<Forecast[]> {
    return db
        .select()
        .from(forecasts)
        .where(eq(forecasts.productId, productId));
}

export async function create(data: NewForecast): Promise<Forecast> {
    const [forecast] = await db
        .insert(forecasts)
        .values(data)
        .returning();

    return forecast;
}

export async function deleteForecast(
    id: string
): Promise<Forecast | undefined> {
    const [forecast] = await db
        .delete(forecasts)
        .where(eq(forecasts.id, id))
        .returning();

    return forecast;
}

export { deleteForecast as delete };