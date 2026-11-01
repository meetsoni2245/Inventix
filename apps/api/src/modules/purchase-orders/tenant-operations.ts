import type Database from 'better-sqlite3';
import { and, eq } from 'drizzle-orm';
import type { db as applicationDb } from '../../db';
import {
  inventory,
  purchaseOrders,
  stockEvents,
  type NewPurchaseOrder,
  type PurchaseOrder,
} from '../../db/schema';
import {
  findActiveOrganizationAccess,
  type OrganizationAccessContext,
} from '../organizations/repository';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';

type DrizzleDatabase = typeof applicationDb;

const scopedPurchaseOrderSelection = `
  SELECT purchase_orders.id,
         purchase_orders.supplier_id AS supplierId,
         purchase_orders.product_id AS productId,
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
      .prepare(`${scopedPurchaseOrderSelection} WHERE purchase_orders.id = ?`)
      .get(organizationId, organizationId, id) as PurchaseOrder | undefined;
  }

  function findAll(organization: OrganizationAccessContext | undefined): PurchaseOrder[] {
    const { organizationId } = requireActiveOrganization(organization);
    return sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         ORDER BY purchase_orders.created_at, purchase_orders.id`
      )
      .all(organizationId, organizationId) as PurchaseOrder[];
  }

  function findById(
    id: string,
    organization: OrganizationAccessContext | undefined
  ): PurchaseOrder | undefined {
    const { organizationId } = requireActiveOrganization(organization);
    return findByIdForOrganization(id, organizationId);
  }

  function findBySupplierId(
    supplierId: string,
    organization: OrganizationAccessContext | undefined
  ): PurchaseOrder[] {
    const { organizationId } = requireActiveOrganization(organization);
    return sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         WHERE purchase_orders.supplier_id = ?
         ORDER BY purchase_orders.created_at, purchase_orders.id`
      )
      .all(organizationId, organizationId, supplierId) as PurchaseOrder[];
  }

  function findByProductId(
    productId: string,
    organization: OrganizationAccessContext | undefined
  ): PurchaseOrder[] {
    const { organizationId } = requireActiveOrganization(organization);
    return sqlite
      .prepare(
        `${scopedPurchaseOrderSelection}
         WHERE purchase_orders.product_id = ?
         ORDER BY purchase_orders.created_at, purchase_orders.id`
      )
      .all(organizationId, organizationId, productId) as PurchaseOrder[];
  }

  function create(
    data: NewPurchaseOrder,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrder {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      requireOwnedSupplier(organizationId, data.supplierId);
      requireOwnedProduct(organizationId, data.productId);

      if (data.status === 'received') {
        throw new ConflictError("Cannot create a purchase order with status 'received'");
      }

      const expectedTotal = data.quantity * data.unitPriceInCents;
      if (data.totalPriceInCents !== expectedTotal) {
        throw new ConflictError(
          `Purchase order total (${data.totalPriceInCents}) must equal quantity × unit price (${expectedTotal})`
        );
      }

      const purchaseOrder = db.insert(purchaseOrders).values(data).returning().get();
      if (!purchaseOrder) {
        throw new ConflictError('Purchase order could not be created');
      }
      return purchaseOrder;
    });

    return transaction.immediate();
  }

  function update(
    id: string,
    data: Partial<NewPurchaseOrder>,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrder {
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
      return updated;
    });

    return transaction.immediate();
  }

  function receive(
    id: string,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrder {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      const purchaseOrder = findByIdForOrganization(id, organizationId);

      if (!purchaseOrder) {
        throw new NotFoundError('Purchase order not found');
      }
      if (purchaseOrder.status !== 'pending') {
        throw new ConflictError(`Purchase order with ID '${id}' is not receivable`);
      }

      const stock = sqlite
        .prepare(
          `SELECT inventory.id,
                  inventory.quantity,
                  inventory.reserved_quantity AS reservedQuantity,
                  inventory.reorder_level AS reorderLevel
             FROM inventory
             INNER JOIN products
               ON products.id = inventory.product_id
              AND products.organization_id = ?
            WHERE inventory.product_id = ?`
        )
        .get(organizationId, purchaseOrder.productId) as
        | {
            id: string;
            quantity: number;
            reservedQuantity: number;
            reorderLevel: number;
          }
        | undefined;
      if (!stock) {
        throw new NotFoundError(`Inventory for product '${purchaseOrder.productId}' not found`);
      }

      const updatedStock = db
        .update(inventory)
        .set({ quantity: stock.quantity + purchaseOrder.quantity })
        .where(and(eq(inventory.id, stock.id), eq(inventory.productId, purchaseOrder.productId)))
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

      const receivedPurchaseOrder = db
        .update(purchaseOrders)
        .set({ status: 'received' })
        .where(eq(purchaseOrders.id, id))
        .returning()
        .get();
      if (!receivedPurchaseOrder) {
        throw new ConflictError('Purchase order could not be marked received');
      }
      return receivedPurchaseOrder;
    });

    return transaction.immediate();
  }

  function remove(
    id: string,
    context: OrganizationAccessContext | undefined
  ): PurchaseOrder {
    const transaction = sqlite.transaction(() => {
      const { organizationId } = requirePurchaseOrderWriter(context);
      const existing = findByIdForOrganization(id, organizationId);
      if (!existing) {
        throw new NotFoundError('Purchase order not found');
      }
      if (existing.status === 'received') {
        throw new ConflictError(`Purchase order with ID '${id}' is already received`);
      }

      const deleted = db
        .delete(purchaseOrders)
        .where(eq(purchaseOrders.id, id))
        .returning()
        .get();
      if (!deleted) {
        throw new NotFoundError('Purchase order not found');
      }
      return deleted;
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
