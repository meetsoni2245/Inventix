import { apiFetch } from '../../lib/api';
import type { CreateSaleInput, Sale } from '../../types';

export async function getSales(): Promise<Sale[]> {
  return apiFetch<Sale[]>('/api/sales');
}

export async function getSaleById(id: string): Promise<Sale> {
  return apiFetch<Sale>(`/api/sales/${encodeURIComponent(id)}`);
}

export async function getSalesByProductId(productId: string): Promise<Sale[]> {
  return apiFetch<Sale[]>(`/api/sales/product/${encodeURIComponent(productId)}`);
}

export async function createSale(input: CreateSaleInput): Promise<Sale> {
  return apiFetch<Sale>('/api/sales', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
