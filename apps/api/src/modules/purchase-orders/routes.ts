import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';
import { purchaseOrderService } from './service';
import {
  createRequirePurchaseOrderTenantSchema,
  createTenantPurchaseOrderRouter,
} from './tenant-routes';

export default createTenantPurchaseOrderRouter(
  createRequireOrganizationContext(sqlite),
  createRequirePurchaseOrderTenantSchema(sqlite),
  purchaseOrderService
);
