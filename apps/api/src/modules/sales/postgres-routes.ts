import { Router, type NextFunction, type Request } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { checkoutSaleSchema } from './schema';
import type { PostgresSalesService } from './postgres';
import { z } from 'zod';

const idempotencyKeySchema = z.string().trim().min(1).max(128);

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!organization) throw new Error('PostgreSQL sales route mounted without organization authorization');
  return organization;
}

export function createPostgresSalesRouter(service: PostgresSalesService) {
  const router = Router();
  router.get('/', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.list(requireOrganization(req).organizationId)); }
    catch (error) { next(error); }
  });
  router.get('/product/:productId', async (req, res, next: NextFunction) => {
    try { res.status(200).json(await service.listByProductId(requireOrganization(req).organizationId, req.params.productId)); }
    catch (error) { next(error); }
  });
  router.get('/transactions/:id', async (req, res, next: NextFunction) => {
    try {
      const result = await service.findTransactionById(requireOrganization(req).organizationId, req.params.id);
      if (!result) { res.status(404).json({ error: { message: 'Sale transaction not found' } }); return; }
      res.status(200).json(result);
    } catch (error) { next(error); }
  });
  router.get('/:id', async (req, res, next: NextFunction) => {
    try {
      const sale = await service.findById(requireOrganization(req).organizationId, req.params.id);
      if (!sale) { res.status(404).json({ error: { message: 'Sale not found' } }); return; }
      res.status(200).json(sale);
    } catch (error) { next(error); }
  });
  router.post('/checkout', async (req, res, next: NextFunction) => {
    try {
      const input = checkoutSaleSchema.parse(req.body);
      const header = req.get('Idempotency-Key');
      const key = header === undefined ? undefined : idempotencyKeySchema.parse(header);
      res.status(201).json(await service.checkout(requireOrganization(req).organizationId, input, key));
    } catch (error) { next(error); }
  });
  router.post('/', async (req, res, next: NextFunction) => {
    try {
      const input = checkoutSaleSchema.parse({
        items: [{ productId: req.body?.productId, quantity: req.body?.quantity }],
        soldAt: req.body?.soldAt,
      });
      const header = req.get('Idempotency-Key');
      const key = header === undefined ? undefined : idempotencyKeySchema.parse(header);
      res.status(201).json(await service.checkout(requireOrganization(req).organizationId, input, key));
    } catch (error) { next(error); }
  });
  return router;
}
