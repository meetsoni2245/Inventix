import type { NextFunction, Response } from 'express';
import { env } from '../config/env';
import { createAuthenticate, type AuthenticatedRequest } from './authentication';
import { findById } from '../modules/auth/postgres';
import type { UserRole } from '../modules/users/roles';

export type { AuthenticatedRequest } from './authentication';

export const authenticatePostgres = createAuthenticate(async (id) => {
  const user = await findById(id);
  return user
    ? { id: user.id, email: user.email, role: user.role, isActive: user.isActive ? 1 : 0 }
    : undefined;
}, env.JWT_SECRET);

export function authorizePostgresRoles(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: { message: 'Authentication required' } });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: { message: 'Forbidden' } });
      return;
    }
    next();
  };
}
