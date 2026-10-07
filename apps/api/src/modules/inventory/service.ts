// TODO: Inventory service
import type { Inventory, NewInventory } from '../../db/schema';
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
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Inventory with ID '${id}' not found`);
  }

  resolveInventoryQuantities(existing, data);

  return repository.update(id, data) as Promise<Inventory>;
}

export async function deleteInventory(id: string): Promise<Inventory> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Inventory with ID '${id}' not found`);
  }

  return repository.delete(id) as Promise<Inventory>;
}
