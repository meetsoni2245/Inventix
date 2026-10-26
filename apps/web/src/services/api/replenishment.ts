import { apiFetch } from '../../lib/api';
import type {
  CreateReplenishmentInput,
  Replenishment,
  UpdateReplenishmentInput,
} from '../../types';

export async function getReplenishments(): Promise<Replenishment[]> {
  return apiFetch<Replenishment[]>('/api/replenishments');
}

export async function getReplenishmentById(id: string): Promise<Replenishment> {
  return apiFetch<Replenishment>(`/api/replenishments/${encodeURIComponent(id)}`);
}

export async function getReplenishmentsByProductId(productId: string): Promise<Replenishment[]> {
  return apiFetch<Replenishment[]>(`/api/replenishments/product/${encodeURIComponent(productId)}`);
}

export async function createReplenishment(
  input: CreateReplenishmentInput
): Promise<Replenishment> {
  return apiFetch<Replenishment>('/api/replenishments', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateReplenishment(
  id: string,
  input: UpdateReplenishmentInput
): Promise<Replenishment> {
  return apiFetch<Replenishment>(`/api/replenishments/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteReplenishment(id: string): Promise<Replenishment> {
  return apiFetch<Replenishment>(`/api/replenishments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
