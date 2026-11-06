import { tenantApiFetch } from '../../lib/api';
import type {
  CreateReplenishmentInput,
  Replenishment,
  UpdateReplenishmentInput,
} from '../../types';

export async function getReplenishments(organizationId: string): Promise<Replenishment[]> {
  return tenantApiFetch<Replenishment[]>('/api/replenishments', organizationId);
}

export interface ReplenishmentSuggestion {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  reservedQuantity: number;
  availableQuantity: number;
  reorderLevel: number;
  suggestedQuantity: number;
}

export async function getReplenishmentSuggestions(organizationId: string): Promise<ReplenishmentSuggestion[]> {
  return tenantApiFetch<ReplenishmentSuggestion[]>('/api/replenishments/suggestions', organizationId);
}

export async function getReplenishmentById(organizationId: string, id: string): Promise<Replenishment> {
  return tenantApiFetch<Replenishment>(`/api/replenishments/${encodeURIComponent(id)}`, organizationId);
}

export async function getReplenishmentsByProductId(organizationId: string, productId: string): Promise<Replenishment[]> {
  return tenantApiFetch<Replenishment[]>(`/api/replenishments/product/${encodeURIComponent(productId)}`, organizationId);
}

export async function createReplenishment(
  organizationId: string,
  input: CreateReplenishmentInput
): Promise<Replenishment> {
  return tenantApiFetch<Replenishment>('/api/replenishments', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateReplenishment(
  organizationId: string,
  id: string,
  input: UpdateReplenishmentInput
): Promise<Replenishment> {
  return tenantApiFetch<Replenishment>(`/api/replenishments/${encodeURIComponent(id)}`, organizationId, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteReplenishment(organizationId: string, id: string): Promise<Replenishment> {
  return tenantApiFetch<Replenishment>(`/api/replenishments/${encodeURIComponent(id)}`, organizationId, {
    method: 'DELETE',
  });
}
