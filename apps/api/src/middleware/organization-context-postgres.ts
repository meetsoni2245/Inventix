import type { NextFunction, Response } from 'express';
import { findActiveOrganizationAccess } from '../modules/organizations/postgres';
import { authenticatePostgres } from './auth-postgres';
import type { OrganizationRequest } from './organization-context';

export function createRequirePostgresOrganizationContext() {
  return async function requireOrganizationContext(
    req: OrganizationRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    if (!req.user) {
      res.status(401).json({ error: { message: 'Authentication required' } });
      return;
    }
    const selectedOrganizationId = req.headers['x-organization-id'];
    if (typeof selectedOrganizationId !== 'string' || !selectedOrganizationId.trim()) {
      res.status(400).json({ error: { message: 'Organization context required' } });
      return;
    }
    try {
      const organizationId = selectedOrganizationId.trim();
      const context = await findActiveOrganizationAccess(organizationId, req.user.id);
      if (!context || context.organizationId !== organizationId || context.userId !== req.user.id) {
        res.status(404).json({ error: { message: 'Organization not found' } });
        return;
      }
      req.organization = context;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export { authenticatePostgres };
