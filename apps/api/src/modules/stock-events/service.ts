// TODO: Stock-events service
import type { NewStockEvent, StockEvent } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getStockEvents(): Promise<StockEvent[]> {
  return repository.findAll();
}

export async function getStockEventById(id: string): Promise<StockEvent> {
  const event = await repository.findById(id);

  if (!event) {
    throw new NotFoundError(`Stock event with ID '${id}' not found`);
  }

  return event;
}

export async function getStockEventsByProductId(productId: string): Promise<StockEvent[]> {
  return repository.findByProductId(productId);
}

export async function createStockEvent(data: NewStockEvent): Promise<StockEvent> {
  return repository.create(data);
}
