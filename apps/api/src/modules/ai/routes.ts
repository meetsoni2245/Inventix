import { Router } from 'express';
import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';
import { env } from '../../config/env';
import * as controller from './controller';
import { AiUsageGuard } from './usage-guard';

const router = Router();
const requireOrganizationContext = createRequireOrganizationContext(sqlite);

const aiUsageGuard = new AiUsageGuard({
  windowMs: env.AI_RATE_LIMIT_WINDOW_MS,
  userRequestsPerWindow: env.AI_USER_REQUESTS_PER_WINDOW,
  organizationRequestsPerWindow: env.AI_ORGANIZATION_REQUESTS_PER_WINDOW,
  organizationConcurrentRequests: env.AI_ORGANIZATION_CONCURRENT_REQUESTS,
});

// All routes require organization context
router.use(requireOrganizationContext);
// This runs only after authentication (at the API router) and membership validation above.
router.use(aiUsageGuard.middleware());
router.use((_, res, next) => {
  res.locals.aiUsageGuard = aiUsageGuard;
  next();
});

router.post('/forecast/:productId', controller.getProductForecast);
router.post('/stockout/:productId', controller.getProductStockout);
router.post('/replenishment/:productId', controller.getProductReplenishment);

export default router;
