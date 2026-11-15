import { Router } from 'express';
import { createPostgresAuthRouter } from '../modules/auth/postgres-routes';
import { createPostgresUsersRouter } from '../modules/users/postgres-routes';
import { createPostgresOrganizationOnboardingService } from '../modules/organizations/postgres';
import { createOrganizationOnboardingRouter } from '../modules/organizations/onboarding-routes';
import { createPostgresProductRouter } from '../modules/products/postgres-routes';
import { createPostgresProductService } from '../modules/products/postgres';
import { createPostgresSupplierRouter } from '../modules/suppliers/postgres-routes';
import { createPostgresSupplierService } from '../modules/suppliers/postgres';
import { createPostgresInventoryRouter } from '../modules/inventory/postgres-routes';
import { createPostgresInventoryService } from '../modules/inventory/postgres';
import { authenticatePostgres } from '../middleware/auth-postgres';
import { createRequirePostgresOrganizationContext } from '../middleware/organization-context-postgres';
import { checkPostgresHealth } from '../db/postgres';

const unavailableBusinessRouter = Router();
unavailableBusinessRouter.use((_req, res) => {
  res.status(503).json({ error: { message: 'This business module is not available on the PostgreSQL migration boundary' } });
});

const router = Router();
const requireOrganizationContext = createRequirePostgresOrganizationContext();
router.use('/auth', createPostgresAuthRouter());
router.use('/users', authenticatePostgres, createPostgresUsersRouter());
router.use('/organizations', authenticatePostgres, createOrganizationOnboardingRouter(createPostgresOrganizationOnboardingService()));
router.use('/products', authenticatePostgres, requireOrganizationContext, createPostgresProductRouter(createPostgresProductService()));
router.use('/suppliers', authenticatePostgres, requireOrganizationContext, createPostgresSupplierRouter(createPostgresSupplierService()));
router.use('/inventory', authenticatePostgres, requireOrganizationContext, createPostgresInventoryRouter(createPostgresInventoryService()));
for (const mount of ['/inventory', '/products', '/sales', '/stock-events', '/suppliers', '/purchase-orders', '/returns', '/forecasts', '/replenishments', '/ai']) {
  if (mount === '/inventory' || mount === '/products' || mount === '/suppliers') continue;
  router.use(mount, authenticatePostgres, requireOrganizationContext, unavailableBusinessRouter);
}

export default router;
export { checkPostgresHealth as databaseHealthCheck };
