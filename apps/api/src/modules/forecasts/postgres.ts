import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import type { CreateForecastInput } from './schema';

export function createPostgresForecastService(database: PostgresDb = db) {
  async function list(organizationId: string, productId?: string, id?: string) {
    const predicates = [eq(schema.forecasts.organizationId, organizationId)];
    if (productId) predicates.push(eq(schema.forecasts.productId, productId));
    if (id) predicates.push(eq(schema.forecasts.id, id));
    const rows = await database.select().from(schema.forecasts).where(and(...predicates))
      .orderBy(asc(schema.forecasts.forecastDate), asc(schema.forecasts.id));
    return rows.map((row) => ({ ...row, forecastDate: row.forecastDate.toISOString(), confidence: row.confidence === null ? null : Number(row.confidence) }));
  }

  return {
    list: (organizationId: string) => list(organizationId),
    listByProductId: (organizationId: string, productId: string) => list(organizationId, productId),
    findById: async (organizationId: string, id: string) => (await list(organizationId, undefined, id))[0],
    async create(organizationId: string, input: CreateForecastInput) {
      const date = new Date(input.forecastDate);
      if (!Number.isFinite(date.getTime())) throw new BadRequestError('forecastDate must be a valid date');
      const [product] = await database.select({ id: schema.products.id }).from(schema.products).where(and(
        eq(schema.products.id, input.productId), eq(schema.products.organizationId, organizationId),
      ));
      if (!product) throw new NotFoundError(`Product with ID '${input.productId}' not found`);
      const [row] = await database.insert(schema.forecasts).values({
        organizationId,
        productId: input.productId,
        forecastDate: date,
        predictedQuantity: input.predictedQuantity,
        modelName: input.modelName,
        confidence: input.confidence === undefined ? null : String(input.confidence),
      }).returning();
      if (!row) throw new Error('Forecast could not be created');
      return { ...row, forecastDate: row.forecastDate.toISOString(), confidence: row.confidence === null ? null : Number(row.confidence) };
    },
    async remove(organizationId: string, id: string) {
      const [row] = await database.delete(schema.forecasts).where(and(
        eq(schema.forecasts.organizationId, organizationId), eq(schema.forecasts.id, id),
      )).returning();
      if (!row) throw new NotFoundError(`Forecast with ID '${id}' not found`);
      return { ...row, forecastDate: row.forecastDate.toISOString(), confidence: row.confidence === null ? null : Number(row.confidence) };
    },
  };
}

export type PostgresForecastService = ReturnType<typeof createPostgresForecastService>;
