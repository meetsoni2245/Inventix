import type { Forecast } from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { CreateForecastInput } from './schema';
import * as repository from './repository';

export async function getForecasts(organization: OrganizationAccessContext): Promise<Forecast[]> {
    return repository.findAll(organization.organizationId);
}

export async function getForecastById(id: string, organization: OrganizationAccessContext): Promise<Forecast> {
    const forecast = await repository.findById(id, organization.organizationId);

    if (!forecast) {
        throw new NotFoundError(`Forecast with ID '${id}' not found`);
    }

    return forecast;
}

export async function getForecastsByProductId(
    productId: string,
    organization: OrganizationAccessContext
): Promise<Forecast[]> {
    return repository.findByProductId(productId, organization.organizationId);
}

export async function createForecast(data: CreateForecastInput, organization: OrganizationAccessContext): Promise<Forecast> {
    return repository.create(data, organization.organizationId);
}

export async function deleteForecast(id: string, organization: OrganizationAccessContext): Promise<Forecast> {
    const existing = await repository.findById(id, organization.organizationId);

    if (!existing) {
        throw new NotFoundError(`Forecast with ID '${id}' not found`);
    }

    const forecast = await repository.delete(id, organization.organizationId);

    if (!forecast) {
        throw new NotFoundError(`Forecast with ID '${id}' not found`);
    }

    return forecast;
}
