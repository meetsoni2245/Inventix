import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError, NotFoundError } from '../../utils/errors';
import type { CreateProductInput, UpdateProductInput } from './schema';

type ProductRow = typeof schema.products.$inferSelect;
export type PostgresProduct = Omit<ProductRow, 'unitPriceInMinorUnits' | 'createdAt' | 'updatedAt'> & {
  unitPriceInCents: number;
  createdAt: string;
  updatedAt: string;
};

function toProduct(row: ProductRow): PostgresProduct {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    sku: row.sku,
    description: row.description,
    category: row.category,
    barcode: row.barcode,
    unitPriceInCents: row.unitPriceInMinorUnits,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isConstraint(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function mapProductWriteError(error: unknown, action: 'create' | 'update' | 'delete'): never {
  if (isConstraint(error, '23505')) {
    throw new ConflictError('Product conflicts with an existing SKU or barcode');
  }
  if (isConstraint(error, '23503') || isConstraint(error, '23514')) {
    throw new ConflictError(
      action === 'delete'
        ? 'Cannot delete product because it has dependent records'
        : 'Product violates a database constraint'
    );
  }
  throw error;
}

export function createPostgresProductService(database: PostgresDb = db) {
  async function findAll(organizationId: string): Promise<PostgresProduct[]> {
    const rows = await database
      .select()
      .from(schema.products)
      .where(eq(schema.products.organizationId, organizationId))
      .orderBy(asc(schema.products.createdAt), asc(schema.products.id));
    return rows.map(toProduct);
  }

  async function findById(organizationId: string, id: string): Promise<PostgresProduct | undefined> {
    const [row] = await database
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.organizationId, organizationId), eq(schema.products.id, id)));
    return row ? toProduct(row) : undefined;
  }

  async function findBySku(organizationId: string, sku: string): Promise<PostgresProduct | undefined> {
    const [row] = await database
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.organizationId, organizationId), eq(schema.products.sku, sku)));
    return row ? toProduct(row) : undefined;
  }

  async function findByBarcode(organizationId: string, barcode: string): Promise<PostgresProduct | undefined> {
    const [row] = await database
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.organizationId, organizationId), eq(schema.products.barcode, barcode)));
    return row ? toProduct(row) : undefined;
  }

  async function create(organizationId: string, input: CreateProductInput): Promise<PostgresProduct> {
    try {
      return await database.transaction(async (tx) => {
        const [row] = await tx
          .insert(schema.products)
          .values({
            organizationId,
            name: input.name,
            sku: input.sku,
            description: input.description ?? null,
            category: input.category ?? null,
            barcode: input.barcode ?? null,
            unitPriceInMinorUnits: input.unitPriceInCents,
          })
          .returning();
        if (!row) throw new Error('Created product could not be reloaded');

        await tx.insert(schema.inventory).values({
          organizationId,
          productId: row.id,
          quantity: 0,
          reservedQuantity: 0,
          reorderLevel: 0,
        });
        return toProduct(row);
      });
    } catch (error) {
      return mapProductWriteError(error, 'create');
    }
  }

  async function update(
    organizationId: string,
    id: string,
    input: UpdateProductInput
  ): Promise<PostgresProduct | undefined> {
    const values: Partial<typeof schema.products.$inferInsert> = {};
    if (input.name !== undefined) values.name = input.name;
    if (input.sku !== undefined) values.sku = input.sku;
    if (input.description !== undefined) values.description = input.description;
    if (input.category !== undefined) values.category = input.category;
    if (input.barcode !== undefined) values.barcode = input.barcode || null;
    if (input.unitPriceInCents !== undefined) values.unitPriceInMinorUnits = input.unitPriceInCents;
    if (Object.keys(values).length === 0) return findById(organizationId, id);

    try {
      const [row] = await database
        .update(schema.products)
        .set({ ...values, updatedAt: new Date() })
        .where(and(eq(schema.products.organizationId, organizationId), eq(schema.products.id, id)))
        .returning();
      return row ? toProduct(row) : undefined;
    } catch (error) {
      return mapProductWriteError(error, 'update');
    }
  }

  async function remove(organizationId: string, id: string): Promise<PostgresProduct | undefined> {
    try {
      return await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.products)
          .where(and(eq(schema.products.organizationId, organizationId), eq(schema.products.id, id)));
        if (!existing) return undefined;

        await tx
          .delete(schema.inventory)
          .where(and(eq(schema.inventory.organizationId, organizationId), eq(schema.inventory.productId, id)));
        const [deleted] = await tx
          .delete(schema.products)
          .where(and(eq(schema.products.organizationId, organizationId), eq(schema.products.id, id)))
          .returning();
        return deleted ? toProduct(deleted) : undefined;
      });
    } catch (error) {
      return mapProductWriteError(error, 'delete');
    }
  }

  return { findAll, findById, findBySku, findByBarcode, create, update, remove };
}

export type PostgresProductService = ReturnType<typeof createPostgresProductService>;

export function productNotFound(id: string): NotFoundError {
  return new NotFoundError(`Product with ID '${id}' not found`);
}
