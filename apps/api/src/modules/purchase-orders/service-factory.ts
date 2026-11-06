import type { NewPurchaseOrder, PurchaseOrder } from '../../db/schema';
import type { CreatePurchaseOrderInput, ReceivePurchaseOrderInput } from './schema';
import { NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { createTenantPurchaseOrderOperations } from './tenant-operations';

export function createPurchaseOrderService(
  tenantOperations: ReturnType<typeof createTenantPurchaseOrderOperations>
) {
  return {
    async getPurchaseOrders(
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder[]> {
      return tenantOperations.findAll(organization);
    },

    async getPurchaseOrderById(
      id: string,
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder> {
      const purchaseOrder = tenantOperations.findById(id, organization);

      if (!purchaseOrder) {
        throw new NotFoundError('Purchase order not found');
      }

      return purchaseOrder;
    },

    async getPurchaseOrdersBySupplierId(
      supplierId: string,
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder[]> {
      return tenantOperations.findBySupplierId(supplierId, organization);
    },

    async getPurchaseOrdersByProductId(
      productId: string,
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder[]> {
      return tenantOperations.findByProductId(productId, organization);
    },

    async createPurchaseOrder(
      data: CreatePurchaseOrderInput | NewPurchaseOrder,
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder> {
      return tenantOperations.create(data, organization);
    },

    async updatePurchaseOrder(
      id: string,
      data: Partial<NewPurchaseOrder>,
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder> {
      return tenantOperations.update(id, data, organization);
    },

    async receivePurchaseOrder(
      id: string,
      organization: OrganizationAccessContext | undefined,
      receipt?: ReceivePurchaseOrderInput
    ): Promise<PurchaseOrder> {
      return tenantOperations.receive(id, organization, receipt);
    },
    async deletePurchaseOrder(
      id: string,
      organization: OrganizationAccessContext | undefined
    ): Promise<PurchaseOrder> {
      return tenantOperations.remove(id, organization);
    },
  };
}

export type PurchaseOrderService = ReturnType<typeof createPurchaseOrderService>;
