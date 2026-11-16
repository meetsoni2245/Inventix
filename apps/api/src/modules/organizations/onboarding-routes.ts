import { Router, type NextFunction, type Request, type Response } from 'express';
import type { AuthenticatedRequest } from '../../middleware/authentication';

export interface OrganizationOnboardingService {
  listForActor(actorId: string): Promise<unknown> | unknown;
  create(actorId: string, input: unknown): Promise<unknown> | unknown;
}

export function createOrganizationOnboardingRouter(service: OrganizationOnboardingService) {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    const actor = req as AuthenticatedRequest;
    if (!actor.user) {
      res.status(401).json({ error: { message: 'Authentication required' } });
      return;
    }

    try {
      res.status(200).json(await service.listForActor(actor.user.id));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    const actor = req as AuthenticatedRequest;
    if (!actor.user) {
      res.status(401).json({ error: { message: 'Authentication required' } });
      return;
    }
    // Tenant creation is a privileged bootstrap operation. The role comes from
    // the authenticated database record, never from the submitted body or JWT.
    if (actor.user.role !== 'admin') {
      res.status(404).json({ error: { message: 'Not found' } });
      return;
    }

    try {
      res.status(201).json(await service.create(actor.user.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
