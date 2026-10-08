// TODO: Suppliers service
import type { NewSupplier, Supplier } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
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

  try {
    return (await repository.delete(id)) as Supplier;
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : '';
    const message = error instanceof Error ? error.message : '';

    if (code.includes('CONSTRAINT') || /foreign key/i.test(message)) {
      throw new ConflictError(
        `Cannot delete supplier with ID '${id}' because it has dependent purchase orders`
      );
    }

    throw error;
  }
}
