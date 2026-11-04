// TODO: Auth routes
import { Router } from 'express';
import * as controller from './controller';
import { rateLimit } from '../../middleware/rate-limit';

const router = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  message: 'Too many login attempts, please try again later',
});

const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  message: 'Too many registration attempts, please try again later',
});

router.post('/register', registerLimiter, controller.register);
router.post('/login', loginLimiter, controller.login);

export default router;
