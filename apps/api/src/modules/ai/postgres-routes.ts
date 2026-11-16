import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { env } from '../../config/env';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { AppError } from '../../utils/errors';
import { AiUsageGuard, AiUsageLimitError } from './usage-guard';
import { productIdParamSchema, forecastRequestSchema, stockoutRequestSchema, replenishmentRequestSchema } from './schema';
import type { PostgresAiService } from './postgres';

function org(req: Request): OrganizationAccessContext {
  const context = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!context) throw new Error('PostgreSQL AI route missing organization context');
  return context;
}

export function createPostgresAiRouter(service: PostgresAiService) {
  const router = Router();
  const guard = new AiUsageGuard({
    windowMs: env.AI_RATE_LIMIT_WINDOW_MS,
    userRequestsPerWindow: env.AI_USER_REQUESTS_PER_WINDOW,
    organizationRequestsPerWindow: env.AI_ORGANIZATION_REQUESTS_PER_WINDOW,
    organizationConcurrentRequests: env.AI_ORGANIZATION_CONCURRENT_REQUESTS,
  });
  router.use(guard.middleware());
  const run = <Input>(operation: (productId: string, organizationId: string, input: Input) => Promise<unknown>, parse: (value: unknown) => Input): RequestHandler =>
    async (req, res, next) => {
      try {
        const context = org(req);
        const productId = productIdParamSchema.parse(String(req.params.productId));
        const input = parse(req.body ?? {});
        const result = await guard.withOrganizationSlot(context.organizationId, () => operation(productId, context.organizationId, input));
        res.status(200).json(result);
      } catch (error) {
        next(error instanceof AiUsageLimitError ? new AppError(error.message, 429) : error);
      }
    };
  router.post('/forecast/:productId', run(service.forecast, (value) => forecastRequestSchema.parse(value)));
  router.post('/stockout/:productId', run(service.stockout, (value) => stockoutRequestSchema.parse(value)));
  router.post('/replenishment/:productId', run(service.replenishment, (value) => replenishmentRequestSchema.parse(value)));
  return router;
}
