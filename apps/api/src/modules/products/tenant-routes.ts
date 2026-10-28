import type Database from 'better-sqlite3';
import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { OrganizationProductPersistence } from './tenant-repository';
import { createTenantProductRepository } from './tenant-repository';
import { createProductSchema, updateProductSchema } from './schema';
import { NotFoundError } from '../../utils/errors';

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new Error('Tenant product route mounted without organization authorization');
  }
  return organization;
}

function requireProductManager(req: Request, res: Response): boolean {
  const role = requireOrganization(req).role;
  if (role === 'Owner' || role === 'Manager') {
    return true;
  }
  res.status(403).json({ error: { message: 'Forbidden' } });
  return false;
}

function handleNotFound(product: unknown, res: Response): boolean {
  if (product !== undefined) {
    return false;
  }
  res.status(404).json({ error: { message: 'Product not found' } });
  return true;
}

export function createRequireProductTenantSchema(database: Database.Database): RequestHandler {
  const hasOrganizationColumn = (
    database.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>
  ).some((column) => column.name === 'organization_id');

  return (_req, res, next) => {
    if (!hasOrganizationColumn) {
      res.status(503).json({
        error: { message: 'Product access is unavailable until the tenant migration is applied' },
      });
      return;
    }
    next();
  };
}

export function createTenantProductRouter(
  requireOrganizationContext: RequestHandler,
  persistence: OrganizationProductPersistence,
  requireTenantSchema: RequestHandler
) {
  const router = Router();
  const repository = createTenantProductRepository(persistence);
  router.use(requireTenantSchema);
  router.use(requireOrganizationContext);

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.status(200).json(await repository.findAll(requireOrganization(req)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/sku/:sku', async (req: Request<{ sku: string }>, res, next) => {
    try {
      const product = await repository.findBySku(requireOrganization(req), req.params.sku);
      if (!product) {
        throw new NotFoundError('Product not found');
      }
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  });

  router.get('/barcode/:barcode', async (req: Request<{ barcode: string }>, res, next) => {
    try {
      const product = await repository.findByBarcode(requireOrganization(req), req.params.barcode);
      if (!product) {
        throw new NotFoundError('Product not found');
      }
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  });

  router.get('/id/:id', async (req: Request<{ id: string }>, res, next) => {
    try {
      const product = await repository.findById(requireOrganization(req), req.params.id);
      if (!product) {
        throw new NotFoundError('Product not found');
      }
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    if (!requireProductManager(req, res)) {
      return;
    }
    try {
      const product = await repository.create(
        requireOrganization(req),
        createProductSchema.parse(req.body)
      );
      res.status(201).json(product);
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', async (req: Request<{ id: string }>, res, next) => {
    if (!requireProductManager(req, res)) {
      return;
    }
    try {
      const product = await repository.update(
        requireOrganization(req),
        req.params.id,
        updateProductSchema.parse(req.body)
      );
      if (handleNotFound(product, res)) {
        return;
      }
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', async (req: Request<{ id: string }>, res, next) => {
    if (!requireProductManager(req, res)) {
      return;
    }
    try {
      const product = await repository.delete(requireOrganization(req), req.params.id);
      if (handleNotFound(product, res)) {
        return;
      }
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
