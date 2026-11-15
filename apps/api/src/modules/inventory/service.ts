// TODO: Inventory service
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import type { Inventory, NewInventory } from '../../db/schema';
import { inventory } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import * as repository from './repository';
import { resolveInventoryQuantities } from './stock-levels';

export async function getInventory(): Promise<Inventory[]> {
  return repository.findAll();
}

export async function getInventoryById(id: string): Promise<Inventory> {
  const item = await repository.findById(id);

  if (!item) {
    throw new NotFoundError(`Inventory with ID '${id}' not found`);
  }

  return item;
}

export async function getInventoryByProductId(productId: string): Promise<Inventory> {
  const item = await repository.findByProductId(productId);

  if (!item) {
    throw new NotFoundError(`Inventory for Product ID '${productId}' not found`);
  }

  return item;
}

export async function createInventory(data: NewInventory): Promise<Inventory> {
  const existing = await repository.findByProductId(data.productId);

  if (existing) {
    throw new ConflictError(`Inventory for Product ID '${data.productId}' already exists`);
  }

  resolveInventoryQuantities(
    { quantity: data.quantity ?? 0, reservedQuantity: data.reservedQuantity ?? 0 },
    {}
  );

  return repository.create(data);
}

export async function updateInventory(id: string, data: Partial<NewInventory>): Promise<Inventory> {
  let updatedItem: Inventory | undefined;

  // This module remains on the SQLite archive path until its location-aware
  // PostgreSQL inventory contract is migrated. Keeping the raw SQLite
  // transaction explicit prevents a PostgreSQL runtime from receiving the
  // SQLite schema and synchronous `.get()` calls through a casted database.
  const transaction = sqlite.transaction(() => {
    const existing = db.select().from(inventory).where(eq(inventory.id, id)).get();

    if (!existing) {
      throw new NotFoundError(`Inventory with ID '${id}' not found`);
    }

    resolveInventoryQuantities(existing, data);

    updatedItem = db
      .update(inventory)
      .set(data)
      .where(eq(inventory.id, id))
      .returning()
      .get();

    if (!updatedItem) {
      throw new NotFoundError(`Inventory with ID '${id}' not found`);
    }
  });

  transaction.immediate();
  return updatedItem!;
}

export async function deleteInventory(id: string): Promise<Inventory> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Inventory with ID '${id}' not found`);
  }

  return repository.delete(id) as Promise<Inventory>;
}
