import type { NextFunction, Request, Response } from 'express';
import { createStockEventSchema } from './schema';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { NotFoundError } from '../../utils/errors';

function getOrganization(req: Request) {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) throw new NotFoundError('Organization not found');
  return organization;
}

export async function getStockEvents(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const events = await service.getStockEvents(getOrganization(req));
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
    const event = await service.getStockEventById(String(req.params.id), getOrganization(req));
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
    const events = await service.getStockEventsByProductId(String(req.params.productId), getOrganization(req));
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
    const event = await service.createStockEvent(input, getOrganization(req));
    res.status(201).json(event);
  } catch (error) {
    next(error);
  }
}
