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
import { NotFoundError } from '../../utils/errors';
import { createInventorySchema, updateInventorySchema } from './schema';
import type { createSqliteTenantInventoryPersistence } from './sqlite-tenant-persistence';

type TenantInventoryPersistence = ReturnType<typeof createSqliteTenantInventoryPersistence>;

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new Error('Tenant inventory route mounted without organization authorization');
  }
  return organization;
}

function requireInventoryManager(req: Request, res: Response): boolean {
  const role = requireOrganization(req).role;
  if (role === 'Owner' || role === 'Manager') {
    return true;
  }
  res.status(403).json({ error: { message: 'Forbidden' } });
  return false;
}

export function createRequireInventoryTenantSchema(database: Database.Database): RequestHandler {
  const hasOrganizationColumn = (
    database.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>
  ).some((column) => column.name === 'organization_id');

  return (_req, res, next) => {
    if (!hasOrganizationColumn) {
      res.status(503).json({
        error: {
          message: 'Inventory access is unavailable until tenant product ownership is enabled',
        },
      });
      return;
    }
    next();
  };
}

export function createTenantInventoryRouter(
  requireOrganizationContext: RequestHandler,
  persistence: TenantInventoryPersistence,
  requireTenantSchema: RequestHandler
) {
  const router = Router();
  router.use(requireTenantSchema);
  router.use(requireOrganizationContext);

  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    try {
      res.status(200).json(persistence.findAll(requireOrganization(req).organizationId));
    } catch (error) {
      next(error);
    }
  });

  router.get('/product/:productId', (req: Request<{ productId: string }>, res, next) => {
    try {
      const item = persistence.findByProductId(
        requireOrganization(req).organizationId,
        req.params.productId
      );
      if (!item) {
        throw new NotFoundError('Inventory not found');
      }
      res.status(200).json(item);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', (req: Request<{ id: string }>, res, next) => {
    try {
      const item = persistence.findById(requireOrganization(req).organizationId, req.params.id);
      if (!item) {
        throw new NotFoundError('Inventory not found');
      }
      res.status(200).json(item);
    } catch (error) {
      next(error);
    }
  });

  router.post('/', (req: Request, res: Response, next: NextFunction) => {
    if (!requireInventoryManager(req, res)) {
      return;
    }
    try {
      const item = persistence.create(
        requireOrganization(req).organizationId,
        createInventorySchema.parse(req.body)
      );
      res.status(201).json(item);
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', (req: Request<{ id: string }>, res, next) => {
    if (!requireInventoryManager(req, res)) {
      return;
    }
    try {
      const item = persistence.update(
        requireOrganization(req).organizationId,
        req.params.id,
        updateInventorySchema.parse(req.body)
      );
      if (!item) {
        throw new NotFoundError('Inventory not found');
      }
      res.status(200).json(item);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', (req: Request<{ id: string }>, res, next) => {
    if (!requireInventoryManager(req, res)) {
      return;
    }
    try {
      const item = persistence.remove(requireOrganization(req).organizationId, req.params.id);
      if (!item) {
        throw new NotFoundError('Inventory not found');
      }
      res.status(200).json(item);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
