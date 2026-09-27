// TODO: Forecasts service
import type { Forecast, NewForecast } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getForecasts(): Promise<Forecast[]> {
    return repository.findAll();
}

export async function getForecastById(id: string): Promise<Forecast> {
    const forecast = await repository.findById(id);

    if (!forecast) {
        throw new NotFoundError(`Forecast with ID '${id}' not found`);
    }

    return forecast;
}

export async function getForecastsByProductId(
    productId: string
): Promise<Forecast[]> {
    return repository.findByProductId(productId);
}

export async function createForecast(data: NewForecast): Promise<Forecast> {
    return repository.create(data);
}

export async function deleteForecast(id: string): Promise<Forecast> {
    const existing = await repository.findById(id);

    if (!existing) {
        throw new NotFoundError(`Forecast with ID '${id}' not found`);
    }

    const forecast = await repository.delete(id);

    if (!forecast) {
        throw new NotFoundError(`Forecast with ID '${id}' not found`);
    }

    return forecast;
}