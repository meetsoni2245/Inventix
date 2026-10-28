import type { NextFunction, Response } from 'express';
import type Database from 'better-sqlite3';
import { ORGANIZATION_MEMBERSHIP_ROLES } from '../db/schema';
import {
  findActiveOrganizationAccess,
  type OrganizationAccessContext,
} from '../modules/organizations/repository';
import type { AuthenticatedRequest } from './authentication';

export interface OrganizationRequest extends AuthenticatedRequest {
  organization?: OrganizationAccessContext;
}

export function createRequireOrganizationContext(database: Database.Database) {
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

    const organizationId = selectedOrganizationId.trim();

    try {
      const context = findActiveOrganizationAccess(database, organizationId, req.user.id);
      if (
        !context ||
        context.organizationId !== organizationId ||
        context.userId !== req.user.id ||
        !ORGANIZATION_MEMBERSHIP_ROLES.some((role) => role === context.role)
      ) {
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
