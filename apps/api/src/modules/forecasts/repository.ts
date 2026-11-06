import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import {
    forecasts,
    products,
    type Forecast,
    type NewForecast,
} from '../../db/schema';
import { NotFoundError } from '../../utils/errors';

export async function findAll(organizationId: string): Promise<Forecast[]> {
    const rows = await db.select({ forecast: forecasts }).from(forecasts)
        .innerJoin(products, eq(forecasts.productId, products.id))
        .where(eq(products.organizationId, organizationId));
    return rows.map(({ forecast }) => forecast);
}

export async function findById(
    id: string,
    organizationId: string
): Promise<Forecast | undefined> {
    const [forecast] = await db
        .select({ forecast: forecasts })
        .from(forecasts)
        .innerJoin(products, eq(forecasts.productId, products.id))
        .where(and(eq(forecasts.id, id), eq(products.organizationId, organizationId)));

    return forecast?.forecast;
}

export async function findByProductId(
    productId: string,
    organizationId: string
): Promise<Forecast[]> {
    const rows = await db
        .select({ forecast: forecasts })
        .from(forecasts)
        .innerJoin(products, eq(forecasts.productId, products.id))
        .where(and(eq(forecasts.productId, productId), eq(products.organizationId, organizationId)));
    return rows.map(({ forecast }) => forecast);
}

export async function create(data: NewForecast, organizationId: string): Promise<Forecast> {
    const product = await db.select({ id: products.id }).from(products)
        .where(and(eq(products.id, data.productId), eq(products.organizationId, organizationId)));
    if (!product[0]) throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    const [forecast] = await db
        .insert(forecasts)
        .values(data)
        .returning();

    return forecast;
}

export async function deleteForecast(
    id: string,
    organizationId: string
): Promise<Forecast | undefined> {
    const [matching] = await db.select({ id: forecasts.id }).from(forecasts)
        .innerJoin(products, eq(forecasts.productId, products.id))
        .where(and(eq(forecasts.id, id), eq(products.organizationId, organizationId)));
    if (!matching) return undefined;
    const [forecast] = await db
        .delete(forecasts)
        .where(eq(forecasts.id, id))
        .returning();

    return forecast;
}

export { deleteForecast as delete };
