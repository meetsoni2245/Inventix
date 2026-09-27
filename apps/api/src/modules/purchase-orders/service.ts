// TODO: Purchase-orders service
import type { NewPurchaseOrder, PurchaseOrder } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getPurchaseOrders(): Promise<PurchaseOrder[]> {
  return repository.findAll();
}

export async function getPurchaseOrderById(id: string): Promise<PurchaseOrder> {
  const purchaseOrder = await repository.findById(id);

  if (!purchaseOrder) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  return purchaseOrder;
}

export async function getPurchaseOrdersBySupplierId(supplierId: string): Promise<PurchaseOrder[]> {
  return repository.findBySupplierId(supplierId);
}

export async function getPurchaseOrdersByProductId(productId: string): Promise<PurchaseOrder[]> {
  return repository.findByProductId(productId);
}

export async function createPurchaseOrder(data: NewPurchaseOrder): Promise<PurchaseOrder> {
  return repository.create(data);
}

export async function updatePurchaseOrder(
  id: string,
  data: Partial<NewPurchaseOrder>
): Promise<PurchaseOrder> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  const purchaseOrder = await repository.update(id, data);

  if (!purchaseOrder) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  return purchaseOrder;
}

export async function deletePurchaseOrder(id: string): Promise<PurchaseOrder> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  const purchaseOrder = await repository.delete(id);

  if (!purchaseOrder) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  return purchaseOrder;
}
