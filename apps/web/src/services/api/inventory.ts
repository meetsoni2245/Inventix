import { tenantApiFetch } from '../../lib/api';
import type { CreateInventoryInput, InventoryItem, UpdateInventoryInput } from '../../types';

export async function getInventory(organizationId: string): Promise<InventoryItem[]> {
  return tenantApiFetch<InventoryItem[]>('/api/inventory', organizationId);
}

export async function getInventoryById(
  organizationId: string,
  id: string
): Promise<InventoryItem> {
  return tenantApiFetch<InventoryItem>(
    `/api/inventory/${encodeURIComponent(id)}`,
    organizationId
  );
}

export async function getInventoryByProductId(
  organizationId: string,
  productId: string
): Promise<InventoryItem> {
  return tenantApiFetch<InventoryItem>(
    `/api/inventory/product/${encodeURIComponent(productId)}`,
    organizationId
  );
}

export async function createInventory(
  organizationId: string,
  input: CreateInventoryInput
): Promise<InventoryItem> {
  return tenantApiFetch<InventoryItem>('/api/inventory', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateInventory(
  organizationId: string,
  id: string,
  input: UpdateInventoryInput
): Promise<InventoryItem> {
  return tenantApiFetch<InventoryItem>(
    `/api/inventory/${encodeURIComponent(id)}`,
    organizationId,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
}

export async function deleteInventory(organizationId: string, id: string): Promise<InventoryItem> {
  return tenantApiFetch<InventoryItem>(
    `/api/inventory/${encodeURIComponent(id)}`,
    organizationId,
    {
      method: 'DELETE',
    }
  );
}
