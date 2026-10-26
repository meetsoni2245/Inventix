import { apiFetch } from '../../lib/api';
import type { CreatePurchaseOrderInput, PurchaseOrder, UpdatePurchaseOrderInput } from '../../types';

export async function getPurchaseOrders(): Promise<PurchaseOrder[]> {
  return apiFetch<PurchaseOrder[]>('/api/purchase-orders');
}

export async function getPurchaseOrderById(id: string): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}`);
}

export async function getPurchaseOrdersBySupplierId(supplierId: string): Promise<PurchaseOrder[]> {
  return apiFetch<PurchaseOrder[]>(`/api/purchase-orders/supplier/${encodeURIComponent(supplierId)}`);
}

export async function getPurchaseOrdersByProductId(productId: string): Promise<PurchaseOrder[]> {
  return apiFetch<PurchaseOrder[]>(`/api/purchase-orders/product/${encodeURIComponent(productId)}`);
}

export async function createPurchaseOrder(input: CreatePurchaseOrderInput): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>('/api/purchase-orders', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function receivePurchaseOrder(id: string): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}/receive`, {
    method: 'POST',
  });
}

export async function updatePurchaseOrder(
  id: string,
  input: UpdatePurchaseOrderInput
): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deletePurchaseOrder(id: string): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
