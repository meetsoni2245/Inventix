// TODO: Returns controller
import type { NextFunction, Request, Response } from 'express';
import { createReturnSchema, updateReturnSchema } from './schema';
import * as service from './service';

export async function getReturns(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const returns = await service.getReturns();
    res.status(200).json(returns);
  } catch (error) {
    next(error);
  }
}

export async function getReturnById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const returnRecord = await service.getReturnById(String(req.params.id));
    res.status(200).json(returnRecord);
  } catch (error) {
    next(error);
  }
}

export async function getReturnsByProductId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const returns = await service.getReturnsByProductId(String(req.params.productId));
    res.status(200).json(returns);
  } catch (error) {
    next(error);
  }
}

export async function createReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = createReturnSchema.parse(req.body);
    const returnRecord = await service.createReturn(input);
    res.status(201).json(returnRecord);
  } catch (error) {
    next(error);
  }
}

export async function updateReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = updateReturnSchema.parse(req.body);
    const returnRecord = await service.updateReturn(String(req.params.id), input);
    res.status(200).json(returnRecord);
  } catch (error) {
    next(error);
  }
}

export async function deleteReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const returnRecord = await service.deleteReturn(String(req.params.id));
    res.status(200).json(returnRecord);
  } catch (error) {
    next(error);
  }
}
