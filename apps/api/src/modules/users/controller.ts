// TODO: Users controller
import type { NextFunction, Request, Response } from 'express';
import * as service from './service';
import { updateUserSchema } from './schema';

export async function getUsers(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const users = await service.getUsers();
    res.status(200).json(users);
  } catch (error) {
    next(error);
  }
}

export async function getUserById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await service.getUserById(String(req.params.id));
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}

export async function updateUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = updateUserSchema.parse(req.body);

    const user = await service.updateUser(String(req.params.id), input);

    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}

export async function deleteUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = await service.deleteUser(String(req.params.id));
    res.status(200).json(user);
  } catch (error) {
    next(error);
  }
}
