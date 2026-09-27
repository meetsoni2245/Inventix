// TODO: Forecasts controller
import type { NextFunction, Request, Response } from 'express';
import { createForecastSchema } from './schema';
import * as service from './service';

export async function getForecasts(
    _req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const forecasts = await service.getForecasts();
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
        const forecast = await service.getForecastById(String(req.params.id));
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
            String(req.params.productId)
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
        const forecast = await service.createForecast(input);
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
        const forecast = await service.deleteForecast(String(req.params.id));
        res.status(200).json(forecast);
    } catch (error) {
        next(error);
    }
}