import { apiFetch } from '../../lib/api';
import type { CreateInventoryInput, InventoryItem, UpdateInventoryInput } from '../../types';

export async function getInventory(): Promise<InventoryItem[]> {
  return apiFetch<InventoryItem[]>('/api/inventory');
}

export async function getInventoryById(id: string): Promise<InventoryItem> {
  return apiFetch<InventoryItem>(`/api/inventory/${encodeURIComponent(id)}`);
}

export async function getInventoryByProductId(productId: string): Promise<InventoryItem> {
  return apiFetch<InventoryItem>(`/api/inventory/product/${encodeURIComponent(productId)}`);
}

export async function createInventory(input: CreateInventoryInput): Promise<InventoryItem> {
  return apiFetch<InventoryItem>('/api/inventory', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateInventory(id: string, input: UpdateInventoryInput): Promise<InventoryItem> {
  return apiFetch<InventoryItem>(`/api/inventory/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteInventory(id: string): Promise<InventoryItem> {
  return apiFetch<InventoryItem>(`/api/inventory/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
