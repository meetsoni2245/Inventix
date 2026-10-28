// TODO: Authentication middleware
import type { NextFunction, Response } from 'express';
import { env } from '../config/env';
import * as usersRepository from '../modules/auth/repository';
import { createAuthenticate, type AuthenticatedRequest } from './authentication';
import type { UserRole } from '../modules/users/roles';

export type { AuthenticatedRequest } from './authentication';
export const authenticate = createAuthenticate(usersRepository.findById, env.JWT_SECRET);

export function authorizeRoles(...roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: { message: 'Authentication required' },
      });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        error: { message: 'Forbidden' },
      });
      return;
    }

    next();
  };
}
