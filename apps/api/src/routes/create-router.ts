import { Router, type RequestHandler } from 'express';
import { mountContainedBusinessRouters, type BusinessRouters } from '../middleware/business-access';

export interface ApiRouteDependencies {
  authenticate: RequestHandler;
  businessRouters: BusinessRouters;
  organizationRouter?: Router;
  tenantProductsRouter?: Router;
  authRouter: Router;
  usersRouter: Router;
}

export function createApiRouter(dependencies: ApiRouteDependencies): Router {
  const router = Router();

  if (dependencies.organizationRouter && dependencies.tenantProductsRouter) {
    mountContainedBusinessRouters(router, dependencies.authenticate, dependencies.businessRouters, [
      'products',
    ]);
    router.use('/organizations', dependencies.authenticate, dependencies.organizationRouter);
    router.use('/products', dependencies.authenticate, dependencies.tenantProductsRouter);
  } else if (dependencies.organizationRouter || dependencies.tenantProductsRouter) {
    throw new Error(
      'Organization onboarding and tenant product routes must be configured together'
    );
  } else {
    mountContainedBusinessRouters(router, dependencies.authenticate, dependencies.businessRouters);
  }
  router.use('/auth', dependencies.authRouter);
  router.use('/users', dependencies.authenticate, dependencies.usersRouter);

  return router;
}
