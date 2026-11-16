import { Router, type NextFunction, type Request, type Response } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { NotFoundError } from '../../utils/errors';
import { createProductSchema, updateProductSchema } from './schema';
import type { PostgresProductService } from './postgres';

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!organization) throw new Error('PostgreSQL product route mounted without organization authorization');
  return organization;
}

function requireManager(req: Request, res: Response): boolean {
  const role = requireOrganization(req).role;
  if (role === 'Owner' || role === 'Manager') return true;
  res.status(403).json({ error: { message: 'Forbidden' } });
  return false;
}

export function createPostgresProductRouter(service: PostgresProductService) {
  const router = Router();

  router.get('/', async (req, res, next: NextFunction) => {
    try {
      res.status(200).json(await service.findAll(requireOrganization(req).organizationId));
    } catch (error) { next(error); }
  });

  router.get('/sku/:sku', async (req: Request<{ sku: string }>, res, next: NextFunction) => {
    try {
      const product = await service.findBySku(requireOrganization(req).organizationId, req.params.sku);
      if (!product) throw new NotFoundError('Product not found');
      res.status(200).json(product);
    } catch (error) { next(error); }
  });

  router.get('/barcode/:barcode', async (req: Request<{ barcode: string }>, res, next: NextFunction) => {
    try {
      const product = await service.findByBarcode(requireOrganization(req).organizationId, req.params.barcode);
      if (!product) throw new NotFoundError('Product not found');
      res.status(200).json(product);
    } catch (error) { next(error); }
  });

  router.get('/id/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
    try {
      const product = await service.findById(requireOrganization(req).organizationId, req.params.id);
      if (!product) throw new NotFoundError('Product not found');
      res.status(200).json(product);
    } catch (error) { next(error); }
  });

  router.post('/', async (req, res, next: NextFunction) => {
    if (!requireManager(req, res)) return;
    try {
      const product = await service.create(requireOrganization(req).organizationId, createProductSchema.parse(req.body));
      res.status(201).json(product);
    } catch (error) { next(error); }
  });

  router.patch('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
    if (!requireManager(req, res)) return;
    try {
      const product = await service.update(requireOrganization(req).organizationId, req.params.id, updateProductSchema.parse(req.body));
      if (!product) throw new NotFoundError('Product not found');
      res.status(200).json(product);
    } catch (error) { next(error); }
  });

  router.delete('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
    if (!requireManager(req, res)) return;
    try {
      const product = await service.remove(requireOrganization(req).organizationId, req.params.id);
      if (!product) throw new NotFoundError('Product not found');
      res.status(200).json(product);
    } catch (error) { next(error); }
  });

  return router;
}
