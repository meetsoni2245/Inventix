// TODO: Purchase-orders service
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import {
  inventory,
  products,
  purchaseOrders,
  stockEvents,
  type NewPurchaseOrder,
  type PurchaseOrder,
} from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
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
  if (data.status === 'received') {
    throw new ConflictError("Cannot create a purchase order with status 'received'");
  }

  const expectedTotal = data.quantity * data.unitPriceInCents;

  if (data.totalPriceInCents !== expectedTotal) {
    throw new ConflictError(
      `Purchase order total (${data.totalPriceInCents}) must equal quantity × unit price (${expectedTotal})`
    );
  }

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

  if (existing.status === 'received') {
    throw new ConflictError(`Purchase order with ID '${id}' is already received`);
  }

  if (data.status === 'received') {
    throw new ConflictError("Cannot update purchase order status to 'received'");
  }

  const finalQuantity = data.quantity ?? existing.quantity;
  const finalUnitPrice = data.unitPriceInCents ?? existing.unitPriceInCents;
  const expectedTotal = finalQuantity * finalUnitPrice;
  const totalProvided = data.totalPriceInCents !== undefined;

  if (totalProvided) {
    if (data.totalPriceInCents !== expectedTotal) {
      throw new ConflictError(
        `Purchase order total (${data.totalPriceInCents}) must equal quantity × unit price (${expectedTotal})`
      );
    }
  } else if (data.quantity !== undefined || data.unitPriceInCents !== undefined) {
    throw new ConflictError(
      'Cannot update quantity or unit price without a matching totalPriceInCents'
    );
  }

  const purchaseOrder = await repository.update(id, data);

  if (!purchaseOrder) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  return purchaseOrder;
}

export async function receivePurchaseOrder(id: string): Promise<PurchaseOrder> {
  let receivedPurchaseOrder: PurchaseOrder | undefined;

  const transaction = sqlite.transaction(() => {
    const purchaseOrder = db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, id))
      .get();

    if (!purchaseOrder) {
      throw new NotFoundError(`Purchase order with ID '${id}' not found`);
    }

    if (purchaseOrder.status !== 'pending') {
      throw new ConflictError(`Purchase order with ID '${id}' is not receivable`);
    }

    const product = db
      .select()
      .from(products)
      .where(eq(products.id, purchaseOrder.productId))
      .get();

    if (!product) {
      throw new NotFoundError(`Product with ID '${purchaseOrder.productId}' not found`);
    }

    const stock = db
      .select()
      .from(inventory)
      .where(eq(inventory.productId, purchaseOrder.productId))
      .get();

    if (!stock) {
      throw new NotFoundError(`Inventory for product '${purchaseOrder.productId}' not found`);
    }

    const updatedStock = db
      .update(inventory)
      .set({
        quantity: stock.quantity + purchaseOrder.quantity,
      })
      .where(eq(inventory.id, stock.id))
      .returning()
      .get();

    if (!updatedStock) {
      throw new ConflictError('Inventory could not be updated');
    }

    const stockEvent = db
      .insert(stockEvents)
      .values({
        productId: purchaseOrder.productId,
        eventType: 'STOCK_IN',
        quantity: purchaseOrder.quantity,
        reason: `Purchase order ${purchaseOrder.id} received`,
      })
      .returning()
      .get();

    if (!stockEvent) {
      throw new ConflictError('Stock event could not be created');
    }

    receivedPurchaseOrder = db
      .update(purchaseOrders)
      .set({
        status: 'received',
      })
      .where(eq(purchaseOrders.id, id))
      .returning()
      .get();

    if (!receivedPurchaseOrder) {
      throw new ConflictError('Purchase order could not be marked received');
    }
  });

  transaction();

  return receivedPurchaseOrder!;
}

export async function deletePurchaseOrder(id: string): Promise<PurchaseOrder> {
  const existing = await repository.findById(id);

  if (!existing) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  if (existing.status === 'received') {
    throw new ConflictError(`Purchase order with ID '${id}' is already received`);
  }

  const purchaseOrder = await repository.delete(id);

  if (!purchaseOrder) {
    throw new NotFoundError(`Purchase order with ID '${id}' not found`);
  }

  return purchaseOrder;
}
