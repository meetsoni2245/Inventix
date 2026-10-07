// TODO: Authentication middleware
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: string;
  };
}

export function authenticate(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith('Bearer ')) {
    res.status(401).json({
      error: { message: 'Authentication required' },
    });
    return;
  }

  const token = authorization.slice(7);

  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { ignoreExpiration: false });

    if (typeof payload !== 'object' || !payload.sub) {
      res.status(401).json({
        error: { message: 'Invalid authentication token' },
      });
      return;
    }

    req.user = {
      id: String(payload.sub),
      email: String(payload.email ?? ''),
      role: String(payload.role ?? ''),
    };

    next();
  } catch {
    res.status(401).json({
      error: { message: 'Invalid or expired authentication token' },
    });
  }
}

export function authorizeRoles(...roles: string[]) {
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
