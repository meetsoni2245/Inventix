import type { NewSale, Sale } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getSales(): Promise<Sale[]> {
  return repository.findAll();
}

export async function getSaleById(id: string): Promise<Sale> {
  const sale = await repository.findById(id);

  if (!sale) {
    throw new NotFoundError(`Sale with ID '${id}' not found`);
  }

  return sale;
}

export async function getSalesByProductId(productId: string): Promise<Sale[]> {
  return repository.findByProductId(productId);
}

export async function createSale(data: NewSale): Promise<Sale> {
  return repository.create(data);
}
