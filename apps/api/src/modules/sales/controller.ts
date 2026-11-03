import type { NextFunction, Request, Response } from 'express';
import { createSaleSchema } from './schema';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/repository';

function getOrganizationContext(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new Error('Organization context is required');
  }
  return organization;
}

export async function getSales(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sales = await service.getSales(getOrganizationContext(req));
    res.status(200).json(sales);
  } catch (error) {
    next(error);
  }
}

export async function getSaleById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sale = await service.getSaleById(String(req.params.id), getOrganizationContext(req));
    res.status(200).json(sale);
  } catch (error) {
    next(error);
  }
}

export async function getSalesByProductId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const sales = await service.getSalesByProductId(
      String(req.params.productId),
      getOrganizationContext(req)
    );
    res.status(200).json(sales);
  } catch (error) {
    next(error);
  }
}

export async function createSale(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const input = createSaleSchema.parse(req.body);
    const organization = getOrganizationContext(req);
    const sale = await service.createSale(input, organization);
    res.status(201).json(sale);
  } catch (error) {
    next(error);
  }
}