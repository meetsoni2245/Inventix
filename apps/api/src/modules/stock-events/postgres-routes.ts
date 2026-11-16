import { Router, type NextFunction, type Request } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { createStockEventSchema } from './schema';
import type { PostgresStockEventsService } from './postgres';

function requireOrganization(req: Request): OrganizationAccessContext {
  const context = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!context) throw new Error('PostgreSQL stock-events route missing organization context');
  return context;
}

export function createPostgresStockEventsRouter(service: PostgresStockEventsService) {
  const router = Router();
  const canAdjust = (req: Request) => {
    const role = requireOrganization(req).role;
    return role === 'Owner' || role === 'Manager';
  };
  router.get('/product/:productId', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.listByProductId(requireOrganization(req).organizationId, req.params.productId)); }
    catch (error) { next(error); }
  });
  router.get('/:id', async (req, res, next: NextFunction) => {
    try {
      const event = await service.findById(requireOrganization(req).organizationId, req.params.id);
      if (!event) { res.status(404).json({ error: { message: 'Stock event not found' } }); return; }
      res.status(200).json(event);
    } catch (error) { next(error); }
  });
  router.get('/', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.list(requireOrganization(req).organizationId)); }
    catch (error) { next(error); }
  });
  router.post('/', async (req, res, next: NextFunction) => {
    if (!canAdjust(req)) { res.status(403).json({ error: { message: 'Forbidden' } }); return; }
    try {
      const input = createStockEventSchema.parse(req.body);
      res.status(201).json(await service.create(requireOrganization(req).organizationId, input));
    } catch (error) { next(error); }
  });
  return router;
}
