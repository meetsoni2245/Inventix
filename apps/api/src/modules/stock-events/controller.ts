// TODO: Stock-events controller
import type { NextFunction, Request, Response } from 'express';
import { createStockEventSchema } from './schema';
import * as service from './service';

export async function getStockEvents(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const events = await service.getStockEvents();
    res.status(200).json(events);
  } catch (error) {
    next(error);
  }
}

export async function getStockEventById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const event = await service.getStockEventById(String(req.params.id));
    res.status(200).json(event);
  } catch (error) {
    next(error);
  }
}

export async function getStockEventsByProductId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const events = await service.getStockEventsByProductId(String(req.params.productId));
    res.status(200).json(events);
  } catch (error) {
    next(error);
  }
}

export async function createStockEvent(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = createStockEventSchema.parse(req.body);
    const event = await service.createStockEvent(input);
    res.status(201).json(event);
  } catch (error) {
    next(error);
  }
}
