// TODO: Suppliers service
import type { NewSupplier, Supplier } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getSuppliers(): Promise<Supplier[]> {
  return repository.findAll();
}

export async function getSupplierById(id: string): Promise<Supplier> {
  const supplier = await repository.findById(id);

  if (!supplier) {
    throw new NotFoundError(`Supplier with ID '${id}' not found`);
  }

  return supplier;
}

export async function createSupplier(data: NewSupplier): Promise<Supplier> {
  return repository.create(data);
}

export async function updateSupplier(id: string, data: Partial<NewSupplier>): Promise<Supplier> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Supplier with ID '${id}' not found`);
  }

  return repository.update(id, data) as Promise<Supplier>;
}

export async function deleteSupplier(id: string): Promise<Supplier> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Supplier with ID '${id}' not found`);
  }

  return repository.delete(id) as Promise<Supplier>;
}
