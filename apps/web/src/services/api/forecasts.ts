import { apiFetch } from '../../lib/api';
import type { CreateForecastInput, Forecast } from '../../types';

export async function getForecasts(): Promise<Forecast[]> {
  return apiFetch<Forecast[]>('/api/forecasts');
}

export async function getForecastById(id: string): Promise<Forecast> {
  return apiFetch<Forecast>(`/api/forecasts/${encodeURIComponent(id)}`);
}

export async function getForecastsByProductId(productId: string): Promise<Forecast[]> {
  return apiFetch<Forecast[]>(`/api/forecasts/product/${encodeURIComponent(productId)}`);
}

export async function createForecast(input: CreateForecastInput): Promise<Forecast> {
  return apiFetch<Forecast>('/api/forecasts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteForecast(id: string): Promise<Forecast> {
  return apiFetch<Forecast>(`/api/forecasts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
