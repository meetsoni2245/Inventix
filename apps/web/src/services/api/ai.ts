import { tenantApiFetch } from '../../lib/api';

export async function getProductForecast(organizationId: string, productId: string): Promise<unknown> {
  return tenantApiFetch<unknown>(`/api/ai/forecast/${encodeURIComponent(productId)}`, organizationId, {
    method: 'POST',
  });
}

export async function getProductStockout(organizationId: string, productId: string): Promise<unknown> {
  return tenantApiFetch<unknown>(`/api/ai/stockout/${encodeURIComponent(productId)}`, organizationId, {
    method: 'POST',
  });
}

export async function getProductReplenishment(organizationId: string, productId: string): Promise<unknown> {
  return tenantApiFetch<unknown>(`/api/ai/replenishment/${encodeURIComponent(productId)}`, organizationId, {
    method: 'POST',
  });
}
