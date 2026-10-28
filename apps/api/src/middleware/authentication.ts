import type { NextFunction, Request, Response } from 'express';
import { verifyTokenSubject } from '../modules/auth/token';
import { isUserRole, type UserRole } from '../modules/users/roles';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: UserRole;
  };
}

export interface AuthenticationUser {
  id: string;
  email: string;
  role: string;
  isActive: number;
}

export function createAuthenticate(
  findUserById: (id: string) => Promise<AuthenticationUser | undefined>,
  secret: string
) {
  return async function authenticate(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const authorization = req.headers.authorization;

    if (!authorization?.startsWith('Bearer ') || !authorization.slice(7).trim()) {
      res.status(401).json({
        error: { message: 'Authentication required' },
      });
      return;
    }

    const id = verifyTokenSubject(authorization.slice(7), secret);
    if (!id) {
      res.status(401).json({
        error: { message: 'Invalid or expired authentication token' },
      });
      return;
    }

    const user = await findUserById(id);
    if (!user || user.isActive !== 1) {
      res.status(401).json({
        error: { message: 'Invalid or expired authentication token' },
      });
      return;
    }
    if (!isUserRole(user.role)) {
      res.status(403).json({
        error: { message: 'Forbidden' },
      });
      return;
    }

    req.user = { id: user.id, email: user.email, role: user.role };
    next();
  };
}
