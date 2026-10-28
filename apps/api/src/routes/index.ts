import { authenticate } from '../middleware/auth';
import { createRequireOrganizationContext } from '../middleware/organization-context';
import { sqlite } from '../db';
import inventoryRouter from '../modules/inventory/routes';
import productsRouter from '../modules/products/routes';
import salesRouter from '../modules/sales/routes';
import stockEventsRouter from '../modules/stock-events/routes';
import suppliersRouter from '../modules/suppliers/routes';
import purchaseOrdersRouter from '../modules/purchase-orders/routes';
import authRouter from '../modules/auth/routes';
import usersRouter from '../modules/users/routes';
import returnsRouter from '../modules/returns/routes';
import forecastsRouter from '../modules/forecasts/routes';
import replenishmentRouter from '../modules/replenishment/routes';
import aiRouter from '../modules/ai/routes';
import { createApiRouter } from './create-router';
import { createOrganizationOnboardingService } from '../modules/organizations/onboarding';
import { createOrganizationOnboardingRouter } from '../modules/organizations/onboarding-routes';
import { createSqliteTenantProductPersistence } from '../modules/products/sqlite-tenant-persistence';
import {
  createRequireProductTenantSchema,
  createTenantProductRouter,
} from '../modules/products/tenant-routes';

export default createApiRouter({
  authenticate,
  businessRouters: {
    inventory: inventoryRouter,
    products: productsRouter,
    sales: salesRouter,
    stockEvents: stockEventsRouter,
    suppliers: suppliersRouter,
    purchaseOrders: purchaseOrdersRouter,
    returns: returnsRouter,
    forecasts: forecastsRouter,
    replenishments: replenishmentRouter,
    ai: aiRouter,
  },
  organizationRouter: createOrganizationOnboardingRouter(
    createOrganizationOnboardingService(sqlite)
  ),
  tenantProductsRouter: createTenantProductRouter(
    createRequireOrganizationContext(sqlite),
    createSqliteTenantProductPersistence(sqlite),
    createRequireProductTenantSchema(sqlite)
  ),
  authRouter,
  usersRouter,
});
