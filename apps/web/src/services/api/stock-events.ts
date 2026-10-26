import { apiFetch } from '../../lib/api';
import type { CreateStockEventInput, StockEvent } from '../../types';

export async function getStockEvents(): Promise<StockEvent[]> {
  return apiFetch<StockEvent[]>('/api/stock-events');
}

export async function getStockEventById(id: string): Promise<StockEvent> {
  return apiFetch<StockEvent>(`/api/stock-events/${encodeURIComponent(id)}`);
}

export async function getStockEventsByProductId(productId: string): Promise<StockEvent[]> {
  return apiFetch<StockEvent[]>(`/api/stock-events/product/${encodeURIComponent(productId)}`);
}

export async function createStockEvent(input: CreateStockEventInput): Promise<StockEvent> {
  return apiFetch<StockEvent>('/api/stock-events', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
