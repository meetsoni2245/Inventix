import { Router, type NextFunction, type Request, type Response } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { createReturnSchema, updateReturnSchema } from './schema';
import type { PostgresReturnsService } from './postgres';

function organization(req: Request): OrganizationAccessContext {
  const context = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!context) throw new Error('PostgreSQL returns route missing organization context');
  return context;
}
function manager(req: Request, res: Response): boolean {
  const role = organization(req).role;
  if (role === 'Owner' || role === 'Manager') return true;
  res.status(403).json({ error: { message: 'Forbidden' } });
  return false;
}

export function createPostgresReturnsRouter(service: PostgresReturnsService) {
  const router = Router();
  router.get('/product/:productId', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.listByProductId(organization(req).organizationId, req.params.productId)); }
    catch (error) { next(error); }
  });
  router.get('/:id', async (req, res, next: NextFunction) => {
    try {
      const record = await service.findById(organization(req).organizationId, req.params.id);
      if (!record) { res.status(404).json({ error: { message: 'Return not found' } }); return; }
      res.status(200).json(record);
    } catch (error) { next(error); }
  });
  router.get('/', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.list(organization(req).organizationId)); }
    catch (error) { next(error); }
  });
  router.post('/', async (req, res, next: NextFunction) => {
    try { res.status(201).json(await service.create(organization(req).organizationId, createReturnSchema.parse(req.body))); }
    catch (error) { next(error); }
  });
  router.patch('/:id', async (req, res, next: NextFunction) => {
    if (!manager(req, res)) return;
    try { res.status(200).json(await service.update(organization(req).organizationId, req.params.id, updateReturnSchema.parse(req.body))); }
    catch (error) { next(error); }
  });
  router.delete('/:id', async (req, res, next: NextFunction) => {
    if (!manager(req, res)) return;
    try { res.status(200).json(await service.remove(organization(req).organizationId, req.params.id)); }
    catch (error) { next(error); }
  });
  return router;
}
