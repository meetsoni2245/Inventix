// TODO: Auth controller
import type { NextFunction, Request, Response } from 'express';
import { loginSchema, registerSchema } from './schema';
import * as service from './service';

export async function register(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = registerSchema.parse(req.body);

    const user = await service.registerUser(input.name, input.email, input.password);

    res.status(201).json(user);
  } catch (error) {
    next(error);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = loginSchema.parse(req.body);

    const result = await service.loginUser(input.email, input.password);

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
