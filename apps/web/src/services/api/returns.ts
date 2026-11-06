import { tenantApiFetch } from '../../lib/api';
import type { CreateReturnInput, ReturnItem, UpdateReturnInput } from '../../types';

export async function getReturns(organizationId: string): Promise<ReturnItem[]> {
  return tenantApiFetch<ReturnItem[]>('/api/returns', organizationId);
}

export async function getReturnById(organizationId: string, id: string): Promise<ReturnItem> {
  return tenantApiFetch<ReturnItem>(`/api/returns/${encodeURIComponent(id)}`, organizationId);
}

export async function getReturnsByProductId(organizationId: string, productId: string): Promise<ReturnItem[]> {
  return tenantApiFetch<ReturnItem[]>(`/api/returns/product/${encodeURIComponent(productId)}`, organizationId);
}

export async function createReturn(organizationId: string, input: CreateReturnInput): Promise<ReturnItem[]> {
  return tenantApiFetch<ReturnItem[]>('/api/returns', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateReturn(organizationId: string, id: string, input: UpdateReturnInput): Promise<ReturnItem> {
  return tenantApiFetch<ReturnItem>(`/api/returns/${encodeURIComponent(id)}`, organizationId, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteReturn(organizationId: string, id: string): Promise<ReturnItem> {
  return tenantApiFetch<ReturnItem>(`/api/returns/${encodeURIComponent(id)}`, organizationId, {
    method: 'DELETE',
  });
}
