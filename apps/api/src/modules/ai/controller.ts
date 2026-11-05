/**
 * AI insights controller.
 *
 * Express loads business data from its own DB, then proxies analysis to FastAPI.
 * Recommendations are advisory and never mutate inventory or purchase orders.
 */
import type { NextFunction, Request, Response } from 'express';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { AppError } from '../../utils/errors';
import { AiUsageGuard, AiUsageLimitError } from './usage-guard';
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

function getUsageGuard(res: Response): AiUsageGuard {
  const guard = res.locals.aiUsageGuard;
  if (!(guard instanceof AiUsageGuard)) {
    throw new Error('AI usage guard is required');
  }
  return guard;
}

async function runWithOrganizationSlot<T>(
  res: Response,
  organizationId: string,
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await getUsageGuard(res).withOrganizationSlot(organizationId, operation);
  } catch (error) {
    if (error instanceof AiUsageLimitError) {
      throw new AppError(error.message, 429);
    }
    throw error;
  }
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
    const result = await runWithOrganizationSlot(res, organization.organizationId, () =>
      service.forecastProduct(productId, input, organization.organizationId)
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
    const result = await runWithOrganizationSlot(res, organization.organizationId, () =>
      service.analyzeStockout(productId, input, organization.organizationId)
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
    const result = await runWithOrganizationSlot(res, organization.organizationId, () =>
      service.recommendReplenishment(productId, input, organization.organizationId)
    );
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
