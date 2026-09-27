// TODO: Returns service
import type { NewReturn, Return } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getReturns(): Promise<Return[]> {
  return repository.findAll();
}

export async function getReturnById(id: string): Promise<Return> {
  const returnRecord = await repository.findById(id);

  if (!returnRecord) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  return returnRecord;
}

export async function getReturnsByProductId(productId: string): Promise<Return[]> {
  return repository.findByProductId(productId);
}

export async function createReturn(data: NewReturn): Promise<Return> {
  return repository.create(data);
}

export async function updateReturn(id: string, data: Partial<NewReturn>): Promise<Return> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  const returnRecord = await repository.update(id, data);

  if (!returnRecord) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  return returnRecord;
}

export async function deleteReturn(id: string): Promise<Return> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  const returnRecord = await repository.delete(id);

  if (!returnRecord) {
    throw new NotFoundError(`Return with ID '${id}' not found`);
  }

  return returnRecord;
}
