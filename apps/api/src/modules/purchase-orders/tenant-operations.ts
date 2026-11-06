import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { db as applicationDb } from '../../db';
import {
  inventory,
  purchaseOrders,
  purchaseOrderItems,
  stockEvents,
  type NewPurchaseOrder,
  type PurchaseOrder,
  type PurchaseOrderItem,
} from '../../db/schema';
import {
  findActiveOrganizationAccess,
  type OrganizationAccessContext,
} from '../organizations/repository';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import type {
  CreatePurchaseOrderInput,
  ReceivePurchaseOrderInput,
} from './schema';

type DrizzleDatabase = typeof applicationDb;
type LegacySingleItemPurchaseOrderInput = NewPurchaseOrder;

export type PurchaseOrderWithItems = PurchaseOrder & { items: PurchaseOrderItem[] };

const scopedPurchaseOrderSelection = `
  SELECT purchase_orders.id,
         purchase_orders.supplier_id AS supplierId,
         purchase_orders.product_id AS productId,
         purchase_orders.organization_id AS organizationId,
         purchase_orders.po_number AS poNumber,
         purchase_orders.subtotal_in_cents AS subtotalInCents,
         purchase_orders.quantity,
         purchase_orders.unit_price_in_cents AS unitPriceInCents,
         purchase_orders.total_price_in_cents AS totalPriceInCents,
         purchase_orders.status,
         purchase_orders.ordered_at AS orderedAt,
         purchase_orders.expected_at AS expectedAt,
         purchase_orders.created_at AS createdAt,
         purchase_orders.updated_at AS updatedAt
    FROM purchase_orders
    INNER JOIN suppliers
      ON suppliers.id = purchase_orders.supplier_id
     AND suppliers.organization_id = ?
    INNER JOIN products
      ON products.id = purchase_orders.product_id
     AND products.organization_id = ?`;

export function createTenantPurchaseOrderOperations(
  sqlite: Database.Database,
  db: DrizzleDatabase
) {
  function requireActiveOrganization(
    context: OrganizationAccessContext | undefined
  ): OrganizationAccessContext {
    if (
      !context ||
      typeof context.userId !== 'string' ||
      !context.userId.trim() ||
      typeof context.organizationId !== 'string' ||
      !context.organizationId.trim()
    ) {
      throw new NotFoundError('Organization not found');
    }

    const activeContext = findActiveOrganizationAccess(
      sqlite,
      context.organizationId,
      context.userId
    );
    if (!activeContext) {
      throw new NotFoundError('Organization not found');
    }
    return activeContext;
  }

  function requirePurchaseOrderWriter(
    context: OrganizationAccessContext | undefined
  ): OrganizationAccessContext {
    const activeContext = requireActiveOrganization(context);
    if (activeContext.role !== 'Owner' && activeContext.role !== 'Manager') {
      throw new ForbiddenError();
    }
    return activeContext;
  }

  function requireOwnedSupplier(
    organizationId: string,
    supplierId: string,
    message = 'Supplier not found'
  ): void {
    const supplier = sqlite
      .prepare('SELECT id FROM suppliers WHERE id = ? AND organization_id = ?')
      .get(supplierId, organizationId);
    if (!supplier) {
      throw new NotFoundError(message);
    }
  }

  function requireOwnedProduct(
    organizationId: string,
    productId: string,
    message = 'Product not found'
  ): void {
    const product = sqlite
      .prepare('SELECT id FROM products WHERE id = ? AND organization_id = ?')
      .get(productId, organizationId);
    if (!product) {
      throw new NotFoundError(message);
    }
  }

  function findByIdForOrganization(
    id: string,
    organizationId: string
  ): PurchaseOrder | undefined {
    return sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         WHERE purchase_orders.organization_id = ?
           AND purchase_orders.id = ?`
      )
      .get(organizationId, organizationId, organizationId, id) as PurchaseOrder | undefined;
  }

  function withItems(purchaseOrder: PurchaseOrder): PurchaseOrderWithItems {
    const items = db
      .select()
      .from(purchaseOrderItems)
      .where(eq(purchaseOrderItems.purchaseOrderId, purchaseOrder.id))
      .all();
    return { ...purchaseOrder, items };
  }

  function findAll(organization: OrganizationAccessContext | undefined): PurchaseOrderWithItems[] {
    const { organizationId } = requireActiveOrganization(organization);
    const purchaseOrdersForOrganization = sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         WHERE purchase_orders.organization_id = ?
         ORDER BY purchase_orders.created_at, purchase_orders.id`
      )
      .all(organizationId, organizationId, organizationId) as PurchaseOrder[];
    return purchaseOrdersForOrganization.map(withItems);
  }

  function findById(
    id: string,
    organization: OrganizationAccessContext | undefined
  ): PurchaseOrderWithItems | undefined {
    const { organizationId } = requireActiveOrganization(organization);
    const purchaseOrder = findByIdForOrganization(id, organizationId);
    return purchaseOrder ? withItems(purchaseOrder) : undefined;
  }

  function findBySupplierId(
    supplierId: string,
    organization: OrganizationAccessContext | undefined
  ): PurchaseOrderWithItems[] {
    const { organizationId } = requireActiveOrganization(organization);
    const purchaseOrdersForSupplier = sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         WHERE purchase_orders.organization_id = ?
           AND purchase_orders.supplier_id = ?
         ORDER BY purchase_orders.created_at, purchase_orders.id`
      )
      .all(organizationId, organizationId, organizationId, supplierId) as PurchaseOrder[];
    return purchaseOrdersForSupplier.map(withItems);
  }

  function findByProductId(
    productId: string,
    organization: OrganizationAccessContext | undefined
  ): PurchaseOrderWithItems[] {
    const { organizationId } = requireActiveOrganization(organization);
    const purchaseOrdersForProduct = sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         WHERE purchase_orders.organization_id = ?
           AND EXISTS (
             SELECT 1
               FROM purchase_order_items AS item
               INNER JOIN products AS item_product
                 ON item_product.id = item.product_id
                AND item_product.organization_id = ?
              WHERE item.purchase_order_id = purchase_orders.id
                AND item.product_id = ?
           )
         ORDER BY purchase_orders.created_at, purchase_orders.id`
      )
      .all(organizationId, organizationId, organizationId, organizationId, productId) as PurchaseOrder[];
    return purchaseOrdersForProduct.map(withItems);
  }

  function create(
    data: CreatePurchaseOrderInput | LegacySingleItemPurchaseOrderInput,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrderWithItems {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      const isMultiItem = 'items' in data;
      const supplierId = data.supplierId;
      const items = isMultiItem
        ? data.items
        : [{ productId: data.productId, orderedQuantity: data.quantity, unitPriceInCents: data.unitPriceInCents }];
      requireOwnedSupplier(organizationId, supplierId);
      if (isMultiItem && (data.status === 'received' || data.status === 'partially_received')) {
        throw new ConflictError('A new purchase order cannot already be received');
      }
      if (!isMultiItem && data.status === 'received') {
        throw new ConflictError("Cannot create a purchase order with status 'received'");
      }
      for (const item of items) {
        requireOwnedProduct(organizationId, item.productId);
        if (!Number.isSafeInteger(item.orderedQuantity * item.unitPriceInCents)) {
          throw new BadRequestError('Purchase order item total is outside the supported range');
        }
      }
      const subtotalInCents = items.reduce(
        (total, item) => total + item.orderedQuantity * item.unitPriceInCents,
        0
      );
      if (!Number.isSafeInteger(subtotalInCents)) {
        throw new BadRequestError('Purchase order total is outside the supported range');
      }
      const firstItem = items[0];
      if (!firstItem) throw new BadRequestError('At least one purchase order item is required');
      const header = isMultiItem
        ? {
            supplierId,
            productId: firstItem.productId,
            organizationId,
            poNumber: `PO-${randomUUID().replaceAll('-', '').toUpperCase()}`,
            subtotalInCents,
            quantity: firstItem.orderedQuantity,
            unitPriceInCents: firstItem.unitPriceInCents,
            totalPriceInCents: subtotalInCents,
            status: data.status ?? 'draft',
            orderedAt: data.orderedAt,
            expectedAt: data.expectedAt,
          }
        : { ...data, organizationId, poNumber: `PO-${randomUUID().replaceAll('-', '').toUpperCase()}`, subtotalInCents };
      const purchaseOrder = db.insert(purchaseOrders).values(header).returning().get();
      if (!purchaseOrder) throw new ConflictError('Purchase order could not be created');
      db.insert(purchaseOrderItems).values(items.map((item) => ({
        purchaseOrderId: purchaseOrder.id,
        productId: item.productId,
        orderedQuantity: item.orderedQuantity,
        unitPriceInCents: item.unitPriceInCents,
        totalPriceInCents: item.orderedQuantity * item.unitPriceInCents,
      }))).run();
      return withItems(purchaseOrder);
    });
    return transaction.immediate();
  }
  function update(
    id: string,
    data: Partial<NewPurchaseOrder>,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrderWithItems {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      const existing = findByIdForOrganization(id, organizationId);
      if (!existing) {
        throw new NotFoundError('Purchase order not found');
      }

      if (existing.status === 'received') {
        throw new ConflictError(`Purchase order with ID '${id}' is already received`);
      }
      if (data.status === 'received') {
        throw new ConflictError("Cannot update purchase order status to 'received'");
      }

      if (data.supplierId !== undefined) {
        requireOwnedSupplier(organizationId, data.supplierId);
      }
      if (data.productId !== undefined) {
        requireOwnedProduct(organizationId, data.productId);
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

      const updated = db
        .update(purchaseOrders)
        .set(data)
        .where(eq(purchaseOrders.id, id))
        .returning()
        .get();
      if (!updated) {
        throw new NotFoundError('Purchase order not found');
      }
      return withItems(updated);
    });

    return transaction.immediate();
  }

  function receive(
    id: string,
    context: OrganizationAccessContext | undefined,
    receipt?: ReceivePurchaseOrderInput
  ): PurchaseOrderWithItems {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      const purchaseOrder = findByIdForOrganization(id, organizationId);
      if (!purchaseOrder) throw new NotFoundError('Purchase order not found');
      if (purchaseOrder.status !== 'pending' && purchaseOrder.status !== 'partially_received') {
        throw new ConflictError(`Purchase order with ID '${id}' is not receivable`);
      }
      const orderItems = db.select().from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, id)).all();
      const receiptItems = receipt?.items ?? orderItems.map((item) => ({
        purchaseOrderItemId: item.id,
        acceptedQuantity: item.orderedQuantity - item.receivedQuantity,
        rejectedQuantity: 0,
      }));
      if (receiptItems.length === 0) throw new BadRequestError('Purchase order has no items');
      for (const line of receiptItems) {
        const item = orderItems.find((candidate) => candidate.id === line.purchaseOrderItemId);
        if (!item) throw new NotFoundError('Purchase order item not found');
        const receivedNow = line.acceptedQuantity + line.rejectedQuantity;
        if (receivedNow <= 0 || receivedNow > item.orderedQuantity - item.receivedQuantity) {
          throw new BadRequestError('Received quantity exceeds the outstanding order quantity');
        }
        requireOwnedProduct(organizationId, item.productId);
        const stock = sqlite.prepare(
          `SELECT inventory.id, inventory.quantity
             FROM inventory
             INNER JOIN products ON products.id = inventory.product_id
              AND products.organization_id = ?
            WHERE inventory.product_id = ?`
        ).get(organizationId, item.productId) as { id: string; quantity: number } | undefined;
        if (!stock) throw new NotFoundError(`Inventory for product '${item.productId}' not found`);
        if (line.acceptedQuantity > 0) {
          const updatedStock = db.update(inventory)
            .set({ quantity: stock.quantity + line.acceptedQuantity })
            .where(and(eq(inventory.id, stock.id), eq(inventory.productId, item.productId)))
            .returning().get();
          if (!updatedStock) throw new ConflictError('Inventory could not be updated');
          const event = db.insert(stockEvents).values({
            productId: item.productId,
            eventType: 'STOCK_IN',
            quantity: line.acceptedQuantity,
            reason: `Purchase order ${purchaseOrder.id} received`,
          }).returning().get();
          if (!event) throw new ConflictError('Stock event could not be created');
        }
        const updatedItem = db.update(purchaseOrderItems).set({
          receivedQuantity: item.receivedQuantity + receivedNow,
          acceptedQuantity: item.acceptedQuantity + line.acceptedQuantity,
          rejectedQuantity: item.rejectedQuantity + line.rejectedQuantity,
        }).where(eq(purchaseOrderItems.id, item.id)).returning().get();
        if (!updatedItem) throw new ConflictError('Purchase order item could not be updated');
      }
      const refreshedItems = db.select().from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, id)).all();
      const complete = refreshedItems.every((item) => item.receivedQuantity === item.orderedQuantity);
      const anyReceived = refreshedItems.some((item) => item.receivedQuantity > 0);
      const updatedOrder = db.update(purchaseOrders).set({
        status: complete ? 'received' : anyReceived ? 'partially_received' : 'pending',
        updatedAt: new Date().toISOString(),
      }).where(eq(purchaseOrders.id, id)).returning().get();
      if (!updatedOrder) throw new ConflictError('Purchase order could not be updated');
      return withItems(updatedOrder);
    });
    return transaction.immediate();
  }
  function remove(
    id: string,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrderWithItems {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      const existing = findByIdForOrganization(id, organizationId);
      if (!existing) {
        throw new NotFoundError('Purchase order not found');
      }
      if (existing.status === 'received') {
        throw new ConflictError(`Purchase order with ID '${id}' is already received`);
      }
      const existingWithItems = withItems(existing);

      const deleted = db
        .delete(purchaseOrders)
        .where(eq(purchaseOrders.id, id))
        .returning()
        .get();
      if (!deleted) {
        throw new NotFoundError('Purchase order not found');
      }
      return { ...deleted, items: existingWithItems.items };
    });

    return transaction.immediate();
  }

  return {
    findAll,
    findById,
    findBySupplierId,
    findByProductId,
    create,
    update,
    receive,
    remove,
  };
}
