import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from '../../middleware/rate-limit';
import { loginSchema, registerSchema } from './schema';
import { loginUser, registerUser } from './postgres';

export function createPostgresAuthRouter(): Router {
  const router = Router();
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5, message: 'Too many login attempts, please try again later' });
  const registerLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many registration attempts, please try again later' });

  router.post('/register', registerLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = registerSchema.parse(req.body);
      res.status(201).json(await registerUser(input.name, input.email, input.password));
    } catch (error) { next(error); }
  });
  router.post('/login', loginLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = loginSchema.parse(req.body);
      res.status(200).json(await loginUser(input.email, input.password));
    } catch (error) { next(error); }
  });
  return router;
}
