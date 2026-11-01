import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Supplier } from '../../db/schema';
import { ConflictError } from '../../utils/errors';
import type { CreateSupplierInput, UpdateSupplierInput } from './schema';

const supplierColumns = `
  id,
  organization_id AS organizationId,
  name,
  email,
  phone,
  address,
  created_at AS createdAt,
  updated_at AS updatedAt`;

export function createSqliteTenantSupplierPersistence(database: Database.Database) {
  function findAll(organizationId: string): Supplier[] {
    return database
      .prepare(
        `SELECT ${supplierColumns}
         FROM suppliers
         WHERE organization_id = ?
         ORDER BY name COLLATE NOCASE, id`
      )
      .all(organizationId) as Supplier[];
  }

  function findById(organizationId: string, id: string): Supplier | undefined {
    return database
      .prepare(
        `SELECT ${supplierColumns}
         FROM suppliers
         WHERE organization_id = ? AND id = ?`
      )
      .get(organizationId, id) as Supplier | undefined;
  }

  function create(organizationId: string, input: CreateSupplierInput): Supplier {
    const id = randomUUID();
    const transaction = database.transaction((): Supplier => {
      database
        .prepare(
          `INSERT INTO suppliers (id, organization_id, name, email, phone, address)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          organizationId,
          input.name,
          input.email ?? null,
          input.phone ?? null,
          input.address ?? null
        );
      const created = findById(organizationId, id);
      if (!created) {
        throw new Error('Created supplier could not be reloaded');
      }
      return created;
    });
    return transaction.immediate();
  }

  function update(
    organizationId: string,
    id: string,
    input: UpdateSupplierInput
  ): Supplier | undefined {
    const transaction = database.transaction(() => {
      const existing = findById(organizationId, id);
      if (!existing) {
        return undefined;
      }

      const assignments: string[] = [];
      const values: Array<string | null> = [];
      for (const field of ['name', 'email', 'phone', 'address'] as const) {
        const value = input[field];
        if (value !== undefined) {
          assignments.push(`${field} = ?`);
          values.push(value);
        }
      }
      if (assignments.length === 0) {
        return existing;
      }

      const result = database
        .prepare(
          `UPDATE suppliers
           SET ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = ? AND id = ?`
        )
        .run(...values, organizationId, id);
      return result.changes === 1 ? findById(organizationId, id) : undefined;
    });

    return transaction.immediate();
  }

  function remove(organizationId: string, id: string): Supplier | undefined {
    const transaction = database.transaction(() => {
      const existing = findById(organizationId, id);
      if (!existing) {
        return undefined;
      }

      const purchaseOrder = database
        .prepare('SELECT 1 FROM purchase_orders WHERE supplier_id = ? LIMIT 1')
        .get(id);
      if (purchaseOrder) {
        throw new ConflictError('Supplier is referenced by one or more purchase orders');
      }

      const result = database
        .prepare('DELETE FROM suppliers WHERE organization_id = ? AND id = ?')
        .run(organizationId, id);
      if (result.changes !== 1) {
        return undefined;
      }
      return existing;
    });

    try {
      return transaction.immediate();
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY'
      ) {
        throw new ConflictError('Supplier is referenced by one or more purchase orders');
      }
      throw error;
    }
  }

  return { findAll, findById, create, update, remove };
}
