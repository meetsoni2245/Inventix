import type { NextFunction, Request, Response } from 'express';
import { createForecastSchema } from './schema';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { NotFoundError } from '../../utils/errors';

function getOrganization(req: Request) {
    const organization = (req as OrganizationRequest).organization;
    if (!organization) throw new NotFoundError('Organization not found');
    return organization;
}

export async function getForecasts(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const forecasts = await service.getForecasts(getOrganization(req));
        res.status(200).json(forecasts);
    } catch (error) {
        next(error);
    }
}

export async function getForecastById(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const forecast = await service.getForecastById(String(req.params.id), getOrganization(req));
        res.status(200).json(forecast);
    } catch (error) {
        next(error);
    }
}

export async function getForecastsByProductId(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const forecasts = await service.getForecastsByProductId(
            String(req.params.productId), getOrganization(req)
        );
        res.status(200).json(forecasts);
    } catch (error) {
        next(error);
    }
}

export async function createForecast(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const input = createForecastSchema.parse(req.body);
        const forecast = await service.createForecast(input, getOrganization(req));
        res.status(201).json(forecast);
    } catch (error) {
        next(error);
    }
}

export async function deleteForecast(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const forecast = await service.deleteForecast(String(req.params.id), getOrganization(req));
        res.status(200).json(forecast);
    } catch (error) {
        next(error);
    }
}
