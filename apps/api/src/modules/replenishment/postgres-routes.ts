import { Router, type NextFunction, type Request } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { createReplenishmentSchema, updateReplenishmentSchema } from './schema';
import type { PostgresReplenishmentService } from './postgres';

function organization(req: Request): OrganizationAccessContext {
  const context = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!context) throw new Error('PostgreSQL replenishments route missing organization context');
  return context;
}

export function createPostgresReplenishmentRouter(service: PostgresReplenishmentService) {
  const router = Router();
  router.get('/suggestions', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.suggestions(organization(req).organizationId)); }
    catch (error) { next(error); }
  });
  router.get('/product/:productId', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.listByProductId(organization(req).organizationId, req.params.productId)); }
    catch (error) { next(error); }
  });
  router.get('/:id', async (req, res, next: NextFunction) => {
    try {
      const row = await service.findById(organization(req).organizationId, req.params.id);
      if (!row) { res.status(404).json({ error: { message: 'Replenishment not found' } }); return; }
      res.status(200).json(row);
    } catch (error) { next(error); }
  });
  router.get('/', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.list(organization(req).organizationId)); }
    catch (error) { next(error); }
  });
  router.post('/', async (req, res, next: NextFunction) => {
    try { res.status(201).json(await service.create(organization(req).organizationId, createReplenishmentSchema.parse(req.body))); }
    catch (error) { next(error); }
  });
  router.patch('/:id', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.update(organization(req).organizationId, req.params.id, updateReplenishmentSchema.parse(req.body))); }
    catch (error) { next(error); }
  });
  router.delete('/:id', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.remove(organization(req).organizationId, req.params.id)); }
    catch (error) { next(error); }
  });
  return router;
}
