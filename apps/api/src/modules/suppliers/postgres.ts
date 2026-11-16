import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError } from '../../utils/errors';
import type { CreateSupplierInput, UpdateSupplierInput } from './schema';

type SupplierRow = typeof schema.suppliers.$inferSelect;
export type PostgresSupplier = Omit<SupplierRow, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
};

function toSupplier(row: SupplierRow): PostgresSupplier {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isConstraint(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function mapSupplierError(error: unknown): never {
  if (isConstraint(error, '23503')) {
    throw new ConflictError('Supplier is referenced by one or more purchase orders');
  }
  if (isConstraint(error, '23505')) {
    throw new ConflictError('Supplier conflicts with an existing record');
  }
  throw error;
}

export function createPostgresSupplierService(database: PostgresDb = db) {
  async function findAll(organizationId: string): Promise<PostgresSupplier[]> {
    const rows = await database
      .select()
      .from(schema.suppliers)
      .where(eq(schema.suppliers.organizationId, organizationId))
      .orderBy(asc(schema.suppliers.name), asc(schema.suppliers.id));
    return rows.map(toSupplier);
  }

  async function findById(organizationId: string, id: string): Promise<PostgresSupplier | undefined> {
    const [row] = await database
      .select()
      .from(schema.suppliers)
      .where(and(eq(schema.suppliers.organizationId, organizationId), eq(schema.suppliers.id, id)));
    return row ? toSupplier(row) : undefined;
  }

  async function create(organizationId: string, input: CreateSupplierInput): Promise<PostgresSupplier> {
    try {
      const [row] = await database
        .insert(schema.suppliers)
        .values({
          organizationId,
          name: input.name,
          email: input.email ?? null,
          phone: input.phone ?? null,
          address: input.address ?? null,
        })
        .returning();
      if (!row) throw new Error('Created supplier could not be reloaded');
      return toSupplier(row);
    } catch (error) {
      return mapSupplierError(error);
    }
  }

  async function update(
    organizationId: string,
    id: string,
    input: UpdateSupplierInput
  ): Promise<PostgresSupplier | undefined> {
    const values: Partial<typeof schema.suppliers.$inferInsert> = {};
    if (input.name !== undefined) values.name = input.name;
    if (input.email !== undefined) values.email = input.email;
    if (input.phone !== undefined) values.phone = input.phone;
    if (input.address !== undefined) values.address = input.address;
    if (Object.keys(values).length === 0) return findById(organizationId, id);

    try {
      const [row] = await database
        .update(schema.suppliers)
        .set({ ...values, updatedAt: new Date() })
        .where(and(eq(schema.suppliers.organizationId, organizationId), eq(schema.suppliers.id, id)))
        .returning();
      return row ? toSupplier(row) : undefined;
    } catch (error) {
      return mapSupplierError(error);
    }
  }

  async function remove(organizationId: string, id: string): Promise<PostgresSupplier | undefined> {
    try {
      const [row] = await database
        .delete(schema.suppliers)
        .where(and(eq(schema.suppliers.organizationId, organizationId), eq(schema.suppliers.id, id)))
        .returning();
      return row ? toSupplier(row) : undefined;
    } catch (error) {
      return mapSupplierError(error);
    }
  }

  return { findAll, findById, create, update, remove };
}

export type PostgresSupplierService = ReturnType<typeof createPostgresSupplierService>;
