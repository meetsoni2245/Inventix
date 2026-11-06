import type { NextFunction, Request, Response } from 'express';
import {
    createReplenishmentSchema,
    updateReplenishmentSchema,
} from './schema';
import * as service from './service';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { NotFoundError } from '../../utils/errors';

function getOrganization(req: Request) {
    const organization = (req as OrganizationRequest).organization;
    if (!organization) throw new NotFoundError('Organization not found');
    return organization;
}

export async function getReplenishments(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const replenishments = await service.getReplenishments(getOrganization(req));
        res.status(200).json(replenishments);
    } catch (error) {
        next(error);
    }
}

export async function getReplenishmentById(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const replenishment = await service.getReplenishmentById(
            String(req.params.id), getOrganization(req)
        );
        res.status(200).json(replenishment);
    } catch (error) {
        next(error);
    }
}

export async function getReplenishmentsByProductId(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const replenishments = await service.getReplenishmentsByProductId(
            String(req.params.productId), getOrganization(req)
        );
        res.status(200).json(replenishments);
    } catch (error) {
        next(error);
    }
}

export async function createReplenishment(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const input = createReplenishmentSchema.parse(req.body);
        const replenishment = await service.createReplenishment(input, getOrganization(req));
        res.status(201).json(replenishment);
    } catch (error) {
        next(error);
    }
}

export async function updateReplenishment(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const input = updateReplenishmentSchema.parse(req.body);
        const replenishment = await service.updateReplenishment(
            String(req.params.id),
            input,
            getOrganization(req)
        );
        res.status(200).json(replenishment);
    } catch (error) {
        next(error);
    }
}

export async function deleteReplenishment(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const replenishment = await service.deleteReplenishment(
            String(req.params.id), getOrganization(req)
        );
        res.status(200).json(replenishment);
    } catch (error) {
        next(error);
    }
}

export async function getReplenishmentSuggestions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        res.status(200).json(await service.getReplenishmentSuggestions(getOrganization(req)));
    } catch (error) {
        next(error);
    }
}
