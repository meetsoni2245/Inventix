import { Router, type NextFunction, type Request, type Response } from 'express';
import type { createOrganizationOnboardingService } from './onboarding';
import type { AuthenticatedRequest } from '../../middleware/authentication';

type OnboardingService = ReturnType<typeof createOrganizationOnboardingService>;

export function createOrganizationOnboardingRouter(service: OnboardingService) {
  const router = Router();

  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    const actor = req as AuthenticatedRequest;
    if (!actor.user) {
      res.status(401).json({ error: { message: 'Authentication required' } });
      return;
    }

    try {
      res.status(200).json(service.listForActor(actor.user.id));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', (req: Request, res: Response, next: NextFunction) => {
    const actor = req as AuthenticatedRequest;
    if (!actor.user) {
      res.status(401).json({ error: { message: 'Authentication required' } });
      return;
    }

    try {
      res.status(201).json(service.create(actor.user.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
