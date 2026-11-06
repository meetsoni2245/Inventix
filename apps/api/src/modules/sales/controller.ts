import type { NextFunction, Request, Response } from 'express';
import { createSaleSchema, checkoutSaleSchema } from './schema';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { NotFoundError } from '../../utils/errors';

function getOrganizationContext(req: Request) {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new NotFoundError('Organization context is required');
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

export async function getSalesByProductId(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sales = await service.getSalesByProductId(
      String(req.params.productId),
      getOrganizationContext(req),
    );
    res.status(200).json(sales);
  } catch (error) {
    next(error);
  }
}

export async function getSaleTransactionById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const transaction = await service.getSaleTransactionById(
      String(req.params.id),
      getOrganizationContext(req)
    );
    res.status(200).json(transaction);
  } catch (error) {
    next(error);
  }
}

export async function createSale(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const organization = getOrganizationContext(req);
    if (req.body && Array.isArray(req.body.items)) {
      const input = checkoutSaleSchema.parse(req.body);
      const result = await service.checkout(input, organization.organizationId);
      res.status(201).json(result);
      return;
    }
    const input = createSaleSchema.parse(req.body);
    const sale = await service.createSale(input, organization);
    res.status(201).json(sale);
  } catch (error) {
    next(error);
  }
}

export async function checkout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const organization = getOrganizationContext(req);
    const input = checkoutSaleSchema.parse(req.body);
    const result = await service.checkout(input, organization.organizationId);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}
