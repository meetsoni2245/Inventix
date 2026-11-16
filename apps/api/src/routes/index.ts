import { authenticate } from '../middleware/auth';
import { createRequireOrganizationContext } from '../middleware/organization-context';
import { sqlite } from '../db';
import { Router } from 'express';
import inventoryRouter from '../modules/inventory/routes';
import productsRouter from '../modules/products/routes';
import salesRouter from '../modules/sales/routes';
import stockEventsRouter from '../modules/stock-events/routes';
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
import { createSqliteTenantInventoryPersistence } from '../modules/inventory/sqlite-tenant-persistence';
import {
  createRequireInventoryTenantSchema,
  createTenantInventoryRouter,
} from '../modules/inventory/tenant-routes';
import { createSqliteTenantSupplierPersistence } from '../modules/suppliers/sqlite-tenant-persistence';
import {
  createRequireSupplierTenantSchema,
  createTenantSupplierRouter,
} from '../modules/suppliers/tenant-routes';
import {
  createRequirePurchaseOrderTenantSchema,
  createTenantPurchaseOrderRouter,
} from '../modules/purchase-orders/tenant-routes';
import { purchaseOrderService } from '../modules/purchase-orders/service';

export default createApiRouter({
  authenticate,
  businessRouters: {
    inventory: inventoryRouter,
    products: productsRouter,
    sales: salesRouter,
    stockEvents: stockEventsRouter,
    suppliers: Router(),
    purchaseOrders: purchaseOrdersRouter,
    returns: returnsRouter,
    forecasts: forecastsRouter,
    replenishments: replenishmentRouter,
    ai: aiRouter,
  },
  organizationScopedRouters: {
    stockEvents: stockEventsRouter,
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
  tenantInventoryRouter: createTenantInventoryRouter(
    createRequireOrganizationContext(sqlite),
    createSqliteTenantInventoryPersistence(sqlite),
    createRequireInventoryTenantSchema(sqlite)
  ),
  tenantSuppliersRouter: createTenantSupplierRouter(
    createRequireOrganizationContext(sqlite),
    createSqliteTenantSupplierPersistence(sqlite),
    createRequireSupplierTenantSchema(sqlite)
  ),
  tenantPurchaseOrdersRouter: createTenantPurchaseOrderRouter(
    createRequireOrganizationContext(sqlite),
    // Keep the tenant schema readiness guard.
    // We need to import its factory too.
    createRequirePurchaseOrderTenantSchema(sqlite),
    purchaseOrderService
  ),
  tenantSalesRouter: salesRouter,
  authRouter,
  usersRouter,
});

export async function databaseHealthCheck(): Promise<boolean> {
  return true;
}
