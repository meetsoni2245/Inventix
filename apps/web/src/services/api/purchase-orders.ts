import { tenantApiFetch } from '../../lib/api';
import type { CreatePurchaseOrderInput, PurchaseOrder, ReceivePurchaseOrderInput, UpdatePurchaseOrderInput } from '../../types';

export async function getPurchaseOrders(organizationId: string): Promise<PurchaseOrder[]> {
  return tenantApiFetch<PurchaseOrder[]>('/api/purchase-orders', organizationId);
}

export async function getPurchaseOrderById(organizationId: string, id: string): Promise<PurchaseOrder> {
  return tenantApiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}`, organizationId);
}

export async function getPurchaseOrdersBySupplierId(organizationId: string, supplierId: string): Promise<PurchaseOrder[]> {
  return tenantApiFetch<PurchaseOrder[]>(`/api/purchase-orders/supplier/${encodeURIComponent(supplierId)}`, organizationId);
}

export async function getPurchaseOrdersByProductId(organizationId: string, productId: string): Promise<PurchaseOrder[]> {
  return tenantApiFetch<PurchaseOrder[]>(`/api/purchase-orders/product/${encodeURIComponent(productId)}`, organizationId);
}

export async function createPurchaseOrder(organizationId: string, input: CreatePurchaseOrderInput): Promise<PurchaseOrder> {
  return tenantApiFetch<PurchaseOrder>('/api/purchase-orders', organizationId, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function receivePurchaseOrder(organizationId: string, id: string, input?: ReceivePurchaseOrderInput): Promise<PurchaseOrder> {
  return tenantApiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}/receive`, organizationId, {
    method: 'POST',
    ...(input && { body: JSON.stringify(input) }),
  });
}

export async function updatePurchaseOrder(
  organizationId: string,
  id: string,
  input: UpdatePurchaseOrderInput
): Promise<PurchaseOrder> {
  return tenantApiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}`, organizationId, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deletePurchaseOrder(organizationId: string, id: string): Promise<PurchaseOrder> {
  return tenantApiFetch<PurchaseOrder>(`/api/purchase-orders/${encodeURIComponent(id)}`, organizationId, {
    method: 'DELETE',
  });
}
