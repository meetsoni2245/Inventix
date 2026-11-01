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
import type { createSqliteTenantSupplierPersistence } from './sqlite-tenant-persistence';
import { createSupplierSchema, updateSupplierSchema } from './schema';

type TenantSupplierPersistence = ReturnType<typeof createSqliteTenantSupplierPersistence>;

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new Error('Tenant supplier route mounted without organization authorization');
  }
  return organization;
}

function requireSupplierManager(req: Request, res: Response): boolean {
  const role = requireOrganization(req).role;
  if (role === 'Owner' || role === 'Manager') {
    return true;
  }
  res.status(403).json({ error: { message: 'Forbidden' } });
  return false;
}

export function createRequireSupplierTenantSchema(database: Database.Database): RequestHandler {
  const hasOrganizationColumn = (
    database.prepare('PRAGMA table_info(suppliers)').all() as Array<{ name: string }>
  ).some((column) => column.name === 'organization_id');

  return (_req, res, next) => {
    if (!hasOrganizationColumn) {
      res.status(503).json({
        error: {
          message: 'Supplier access is unavailable until tenant supplier ownership is enabled',
        },
      });
      return;
    }
    next();
  };
}

export function createTenantSupplierRouter(
  requireOrganizationContext: RequestHandler,
  persistence: TenantSupplierPersistence,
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

  router.get('/:id', (req: Request<{ id: string }>, res, next) => {
    try {
      const supplier = persistence.findById(
        requireOrganization(req).organizationId,
        req.params.id
      );
      if (!supplier) {
        throw new NotFoundError('Supplier not found');
      }
      res.status(200).json(supplier);
    } catch (error) {
      next(error);
    }
  });

  router.post('/', (req: Request, res: Response, next: NextFunction) => {
    if (!requireSupplierManager(req, res)) {
      return;
    }
    try {
      const supplier = persistence.create(
        requireOrganization(req).organizationId,
        createSupplierSchema.parse(req.body)
      );
      res.status(201).json(supplier);
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', (req: Request<{ id: string }>, res, next) => {
    if (!requireSupplierManager(req, res)) {
      return;
    }
    try {
      const supplier = persistence.update(
        requireOrganization(req).organizationId,
        req.params.id,
        updateSupplierSchema.parse(req.body)
      );
      if (!supplier) {
        throw new NotFoundError('Supplier not found');
      }
      res.status(200).json(supplier);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', (req: Request<{ id: string }>, res, next) => {
    if (!requireSupplierManager(req, res)) {
      return;
    }
    try {
      const supplier = persistence.remove(
        requireOrganization(req).organizationId,
        req.params.id
      );
      if (!supplier) {
        throw new NotFoundError('Supplier not found');
      }
      res.status(200).json(supplier);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
