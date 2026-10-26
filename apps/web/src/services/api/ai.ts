import { apiFetch } from '../../lib/api';

export async function getProductForecast(productId: string): Promise<unknown> {
  return apiFetch<unknown>(`/api/ai/forecast/${encodeURIComponent(productId)}`, {
    method: 'POST',
  });
}

export async function getProductStockout(productId: string): Promise<unknown> {
  return apiFetch<unknown>(`/api/ai/stockout/${encodeURIComponent(productId)}`, {
    method: 'POST',
  });
}

export async function getProductReplenishment(productId: string): Promise<unknown> {
  return apiFetch<unknown>(`/api/ai/replenishment/${encodeURIComponent(productId)}`, {
    method: 'POST',
  });
}
