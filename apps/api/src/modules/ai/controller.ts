/**
 * AI insights controller.
 *
 * Express loads business data from its own DB, then proxies analysis to FastAPI.
 * Recommendations are advisory and never mutate inventory or purchase orders.
 */
import type { NextFunction, Request, Response } from 'express';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import {
  forecastRequestSchema,
  productIdParamSchema,
  replenishmentRequestSchema,
  stockoutRequestSchema,
} from './schema';

function parseProductId(req: Request): string {
  return productIdParamSchema.parse(String(req.params.productId));
}

function getOrganizationContext(req: Request): { organizationId: string } {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new Error('Organization context is required');
  }
  return organization;
}

export async function getProductForecast(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const productId = parseProductId(req);
    const input = forecastRequestSchema.parse(req.body ?? {});
    const organization = getOrganizationContext(req);
    const result = await service.forecastProduct(
      productId,
      input,
      organization.organizationId
    );
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getProductStockout(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const productId = parseProductId(req);
    const input = stockoutRequestSchema.parse(req.body ?? {});
    const organization = getOrganizationContext(req);
    const result = await service.analyzeStockout(
      productId,
      input,
      organization.organizationId
    );
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getProductReplenishment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const productId = parseProductId(req);
    const input = replenishmentRequestSchema.parse(req.body ?? {});
    const organization = getOrganizationContext(req);
    const result = await service.recommendReplenishment(
      productId,
      input,
      organization.organizationId
    );
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
