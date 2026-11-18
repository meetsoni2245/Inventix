import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { NotFoundError } from '../../utils/errors';
import { createSupplierSchema, updateSupplierSchema } from './schema';
import type { PostgresSupplierService } from './postgres';

const supplierIdSchema = z.string().uuid('Supplier ID must be a valid UUID');

function requireOrganization(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
  if (!organization) {
    throw new Error('PostgreSQL supplier route mounted without organization authorization');
  }
  return organization;
}

function requireManager(req: Request, res: Response): boolean {
  const role = requireOrganization(req).role;

  if (role === 'Owner' || role === 'Manager') {
    return true;
  }

  res.status(403).json({ error: { message: 'Forbidden' } });
  return false;
}

export function createPostgresSupplierRouter(service: PostgresSupplierService) {
  const router = Router();

  router.get('/', async (req, res, next: NextFunction) => {
    try {
      res.status(200).json(
        await service.findAll(requireOrganization(req).organizationId)
      );
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
    try {
      const id = supplierIdSchema.parse(req.params.id);
      const supplier = await service.findById(
        requireOrganization(req).organizationId,
        id
      );

      if (!supplier) {
        throw new NotFoundError('Supplier not found');
      }

      res.status(200).json(supplier);
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next: NextFunction) => {
    try {
      if (!requireManager(req, res)) return;

      const supplier = await service.create(
        requireOrganization(req).organizationId,
        createSupplierSchema.parse(req.body)
      );

      res.status(201).json(supplier);
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
    try {
      if (!requireManager(req, res)) return;

      const id = supplierIdSchema.parse(req.params.id);
      const supplier = await service.update(
        requireOrganization(req).organizationId,
        id,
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

  router.delete('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
    try {
      if (!requireManager(req, res)) return;

      const id = supplierIdSchema.parse(req.params.id);
      const supplier = await service.remove(
        requireOrganization(req).organizationId,
        id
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
