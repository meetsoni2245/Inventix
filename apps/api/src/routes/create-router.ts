import { Router, type RequestHandler } from 'express';
import {
  BUSINESS_ROUTER_MOUNTS,
  mountContainedBusinessRouters,
  type BusinessRouterExclusion,
  type BusinessRouterName,
  type BusinessRouters,
} from '../middleware/business-access';

export interface ApiRouteDependencies {
  authenticate: RequestHandler;
  businessRouters: BusinessRouters;
  organizationScopedRouters?: Partial<Pick<BusinessRouters, BusinessRouterName>>;
  organizationRouter?: Router;
  tenantProductsRouter?: Router;
  tenantInventoryRouter?: Router;
  tenantSuppliersRouter?: Router;
  tenantPurchaseOrdersRouter?: Router;
  tenantSalesRouter?: Router;
  authRouter: Router;
  usersRouter: Router;
}

export function createApiRouter(dependencies: ApiRouteDependencies): Router {
  const router = Router();

  if (dependencies.organizationRouter && dependencies.tenantProductsRouter) {
    const containedRoutes: BusinessRouterExclusion[] = ['products',];
    if (dependencies.tenantSalesRouter) {
      containedRoutes.push('sales');
    }
    if (dependencies.tenantInventoryRouter) {
      containedRoutes.push('inventory');
    }
    if (dependencies.tenantSuppliersRouter) {
      containedRoutes.push('suppliers');
    }
    if (dependencies.tenantPurchaseOrdersRouter) {
      containedRoutes.push('purchaseOrders');
    }
    for (const name of Object.keys(dependencies.organizationScopedRouters ?? {}) as BusinessRouterName[]) {
      containedRoutes.push(name);
    }
    mountContainedBusinessRouters(
      router,
      dependencies.authenticate,
      dependencies.businessRouters,
      containedRoutes
    );
    router.use('/organizations', dependencies.authenticate, dependencies.organizationRouter);
    router.use('/products', dependencies.authenticate, dependencies.tenantProductsRouter);
    if (dependencies.tenantInventoryRouter) {
      router.use('/inventory', dependencies.authenticate, dependencies.tenantInventoryRouter);
    }
    if (dependencies.tenantSuppliersRouter) {
      router.use('/suppliers', dependencies.authenticate, dependencies.tenantSuppliersRouter);
    }
    if (dependencies.tenantPurchaseOrdersRouter) {
      router.use(
        '/purchase-orders',
        dependencies.authenticate,
        dependencies.tenantPurchaseOrdersRouter
      );
    }
    if (dependencies.tenantSalesRouter) {
      router.use(
        '/sales',
        dependencies.authenticate,
        dependencies.tenantSalesRouter
      );
    }
    for (const [name, scopedRouter] of Object.entries(dependencies.organizationScopedRouters ?? {}) as Array<[BusinessRouterName, Router]>) {
      const mount = BUSINESS_ROUTER_MOUNTS.find(([routeName]) => routeName === name);
      if (mount) router.use(mount[1], dependencies.authenticate, scopedRouter);
    }

  } else if (
    dependencies.organizationRouter ||
    dependencies.tenantProductsRouter ||
    dependencies.tenantSalesRouter
  ) {
    throw new Error(
      'Organization onboarding, tenant product routes, and tenant sales routes must be configured together'
    );

  } else if (dependencies.tenantInventoryRouter) {
    throw new Error(
      'Tenant inventory routes require organization onboarding and tenant product routes'
    );
  } else if (dependencies.tenantSuppliersRouter) {
    throw new Error(
      'Tenant supplier routes require organization onboarding and tenant product routes'
    );
  } else if (dependencies.tenantPurchaseOrdersRouter) {
    throw new Error(
      'Tenant purchase order routes require organization onboarding and tenant product routes'
    );
  } else {
    mountContainedBusinessRouters(router, dependencies.authenticate, dependencies.businessRouters);
  }
  router.use('/auth', dependencies.authRouter);
  router.use('/users', dependencies.authenticate, dependencies.usersRouter);

  return router;
}
