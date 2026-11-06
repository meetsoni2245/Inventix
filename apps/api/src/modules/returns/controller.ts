import type { NextFunction, Request, Response } from 'express';
import { createReturnSchema, updateReturnSchema } from './schema';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { NotFoundError } from '../../utils/errors';

function getOrganization(req: Request) {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) throw new NotFoundError('Organization not found');
  return organization;
}

export async function getReturns(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const returns = await service.getReturns(getOrganization(req));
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
    const returnRecord = await service.getReturnById(String(req.params.id), getOrganization(req));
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
    const returns = await service.getReturnsByProductId(String(req.params.productId), getOrganization(req));
    res.status(200).json(returns);
  } catch (error) {
    next(error);
  }
}

export async function createReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = createReturnSchema.parse(req.body);
    const returnRecord = await service.createReturn(input, getOrganization(req));
    res.status(201).json(returnRecord);
  } catch (error) {
    next(error);
  }
}

export async function updateReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = updateReturnSchema.parse(req.body);
    const returnRecord = await service.updateReturn(String(req.params.id), input, getOrganization(req));
    res.status(200).json(returnRecord);
  } catch (error) {
    next(error);
  }
}

export async function deleteReturn(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const returnRecord = await service.deleteReturn(String(req.params.id), getOrganization(req));
    res.status(200).json(returnRecord);
  } catch (error) {
    next(error);
  }
}
