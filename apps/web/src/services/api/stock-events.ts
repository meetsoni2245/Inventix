import { tenantApiFetch } from '../../lib/api';
import type { CreateStockEventInput, StockEvent } from '../../types';

export async function getStockEvents(organizationId: string): Promise<StockEvent[]> {
  return tenantApiFetch<StockEvent[]>('/api/stock-events', organizationId);
}

export async function getStockEventById(organizationId: string, id: string): Promise<StockEvent> {
  return tenantApiFetch<StockEvent>(`/api/stock-events/${encodeURIComponent(id)}`, organizationId);
}

export async function getStockEventsByProductId(organizationId: string, productId: string): Promise<StockEvent[]> {
  return tenantApiFetch<StockEvent[]>(`/api/stock-events/product/${encodeURIComponent(productId)}`, organizationId);
}

export async function createStockEvent(organizationId: string, input: CreateStockEventInput): Promise<StockEvent> {
  return tenantApiFetch<StockEvent>('/api/stock-events', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
