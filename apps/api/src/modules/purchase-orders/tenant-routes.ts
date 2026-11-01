import type Database from 'better-sqlite3';
import {
  Router,
  type Request,
  type RequestHandler,
} from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/repository';
import { ForbiddenError } from '../../utils/errors';
import {
  createPurchaseOrderController,
} from './controller';
import type { PurchaseOrderService } from './service-factory';

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new Error('Tenant purchase order route mounted without organization authorization');
  }
  return organization;
}

const requirePurchaseOrderWriter: RequestHandler = (req, res, next) => {
  try {
    const role = requireOrganization(req).role;
    if (role !== 'Owner' && role !== 'Manager') {
      throw new ForbiddenError();
    }
    next();
  } catch (error) {
    next(error);
  }
};

export function createRequirePurchaseOrderTenantSchema(
  database: Database.Database
): RequestHandler {
  const hasTenantOwnership = (table: string): boolean =>
    (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(
      (column) => column.name === 'organization_id'
    );
  const ready = hasTenantOwnership('products') && hasTenantOwnership('suppliers');

  return (_req, res, next) => {
    if (!ready) {
      res.status(503).json({
        error: {
          message: 'Purchase order access is unavailable until tenant ownership is enabled',
        },
      });
      return;
    }
    next();
  };
}

export function createTenantPurchaseOrderRouter(
  requireOrganizationContext: RequestHandler,
  requireTenantSchema: RequestHandler,
  service: PurchaseOrderService
) {
  const router = Router();
  const controller = createPurchaseOrderController(service);
  router.use(requireOrganizationContext);
  router.use(requireTenantSchema);

  router.get('/supplier/:supplierId', controller.getPurchaseOrdersBySupplierId);
  router.get('/product/:productId', controller.getPurchaseOrdersByProductId);
  router.get('/:id', controller.getPurchaseOrderById);
  router.get('/', controller.getPurchaseOrders);
  router.post('/', requirePurchaseOrderWriter, controller.createPurchaseOrder);
  router.post('/:id/receive', requirePurchaseOrderWriter, controller.receivePurchaseOrder);
  router.patch('/:id', requirePurchaseOrderWriter, controller.updatePurchaseOrder);
  router.delete('/:id', requirePurchaseOrderWriter, controller.deletePurchaseOrder);

  return router;
}
