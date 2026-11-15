import { Router, type NextFunction, type Response } from 'express';
import type { AuthenticatedRequest } from '../../middleware/authentication';
import { ForbiddenError, UnauthorizedError } from '../../utils/errors';
import { updateUserSchema } from './schema';
import { canDeleteUser, canReadUser, canUpdateUser } from './policy';
import { authorizePostgresRoles } from '../../middleware/auth-postgres';
import * as service from './postgres';

function requireUser(req: AuthenticatedRequest) {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}

export function createPostgresUsersRouter(): Router {
  const router = Router();
  const getCurrentUser = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.status(200).json(await service.getUserById(requireUser(req).id)); } catch (error) { next(error); }
  };
  const updateCurrentUser = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.status(200).json(await service.updateUser(requireUser(req).id, updateUserSchema.parse(req.body))); } catch (error) { next(error); }
  };
  router.get('/me', getCurrentUser);
  router.patch('/me', updateCurrentUser);
  router.get('/', authorizePostgresRoles('admin'), async (_req, res, next) => {
    try { res.status(200).json(await service.getUsers()); } catch (error) { next(error); }
  });
  router.get('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const actor = requireUser(req); const id = String(req.params.id);
      if (!canReadUser(actor, id)) throw new ForbiddenError();
      res.status(200).json(await service.getUserById(id));
    } catch (error) { next(error); }
  });
  router.patch('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const actor = requireUser(req); const id = String(req.params.id);
      if (!canUpdateUser(actor, id)) throw new ForbiddenError();
      res.status(200).json(await service.updateUser(id, updateUserSchema.parse(req.body)));
    } catch (error) { next(error); }
  });
  router.delete('/:id', authorizePostgresRoles('admin'), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const actor = requireUser(req); const id = String(req.params.id);
      if (!canDeleteUser(actor, id)) throw new ForbiddenError();
      res.status(200).json(await service.deletePublicUser(id));
    } catch (error) { next(error); }
  });
  return router;
}
