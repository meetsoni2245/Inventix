// TODO: Users controller
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../middleware/auth';
import { ForbiddenError, UnauthorizedError } from '../../utils/errors';
import * as service from './service';
import { updateUserSchema } from './schema';
import { canDeleteUser, canReadUser, canUpdateUser } from './policy';

export async function getUsers(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const users = await service.getUsers();
    res.status(200).json(users);
  } catch (error) {
    next(error);
  }
}

function requireUser(req: AuthenticatedRequest): NonNullable<AuthenticatedRequest['user']> {
  if (!req.user) {
    throw new UnauthorizedError();
  }
  return req.user;
}

export async function getCurrentUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = await service.getUserById(requireUser(req).id);
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}

export async function getUserById(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = requireUser(req);
    const id = String(req.params.id);
    if (!canReadUser(actor, id)) {
      throw new ForbiddenError();
    }
    const user = await service.getUserById(id);
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}

export async function updateCurrentUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = await service.updateUser(requireUser(req).id, updateUserSchema.parse(req.body));
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}

export async function updateUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = requireUser(req);
    const id = String(req.params.id);
    if (!canUpdateUser(actor, id)) {
      throw new ForbiddenError();
    }
    const input = updateUserSchema.parse(req.body);
    const user = await service.updateUser(id, input);
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}

export async function deleteUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = requireUser(req);
    const id = String(req.params.id);
    if (!canDeleteUser(actor, id)) {
      throw new ForbiddenError();
    }
    const user = await service.deleteUser(id);
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}
