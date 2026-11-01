import { db, sqlite } from '../../db';
import { createTenantPurchaseOrderOperations } from './tenant-operations';
import { createPurchaseOrderService } from './service-factory';

export { createPurchaseOrderService } from './service-factory';
export type { PurchaseOrderService } from './service-factory';

export const purchaseOrderService = createPurchaseOrderService(
  createTenantPurchaseOrderOperations(sqlite, db)
);

export const {
  getPurchaseOrders,
  getPurchaseOrderById,
  getPurchaseOrdersBySupplierId,
  getPurchaseOrdersByProductId,
  createPurchaseOrder,
  updatePurchaseOrder,
  receivePurchaseOrder,
  deletePurchaseOrder,
} = purchaseOrderService;
