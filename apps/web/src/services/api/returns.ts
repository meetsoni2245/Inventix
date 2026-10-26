import { apiFetch } from '../../lib/api';
import type { CreateReturnInput, ReturnItem, UpdateReturnInput } from '../../types';

export async function getReturns(): Promise<ReturnItem[]> {
  return apiFetch<ReturnItem[]>('/api/returns');
}

export async function getReturnById(id: string): Promise<ReturnItem> {
  return apiFetch<ReturnItem>(`/api/returns/${encodeURIComponent(id)}`);
}

export async function getReturnsByProductId(productId: string): Promise<ReturnItem[]> {
  return apiFetch<ReturnItem[]>(`/api/returns/product/${encodeURIComponent(productId)}`);
}

export async function createReturn(input: CreateReturnInput): Promise<ReturnItem> {
  return apiFetch<ReturnItem>('/api/returns', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateReturn(id: string, input: UpdateReturnInput): Promise<ReturnItem> {
  return apiFetch<ReturnItem>(`/api/returns/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteReturn(id: string): Promise<ReturnItem> {
  return apiFetch<ReturnItem>(`/api/returns/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
