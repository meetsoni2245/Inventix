import { tenantApiFetch } from '../../lib/api';
import type { CreateForecastInput, Forecast } from '../../types';

export async function getForecasts(organizationId: string): Promise<Forecast[]> {
  return tenantApiFetch<Forecast[]>('/api/forecasts', organizationId);
}

export async function getForecastById(organizationId: string, id: string): Promise<Forecast> {
  return tenantApiFetch<Forecast>(`/api/forecasts/${encodeURIComponent(id)}`, organizationId);
}

export async function getForecastsByProductId(organizationId: string, productId: string): Promise<Forecast[]> {
  return tenantApiFetch<Forecast[]>(`/api/forecasts/product/${encodeURIComponent(productId)}`, organizationId);
}

export async function createForecast(organizationId: string, input: CreateForecastInput): Promise<Forecast> {
  return tenantApiFetch<Forecast>('/api/forecasts', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteForecast(organizationId: string, id: string): Promise<Forecast> {
  return tenantApiFetch<Forecast>(`/api/forecasts/${encodeURIComponent(id)}`, organizationId, {
    method: 'DELETE',
  });
}
