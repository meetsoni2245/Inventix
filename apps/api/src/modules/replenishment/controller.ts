// TODO: Replenishment controller
import type { NextFunction, Request, Response } from 'express';
import {
    createReplenishmentSchema,
    updateReplenishmentSchema,
} from './schema';
import * as service from './service';

export async function getReplenishments(
    _req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const replenishments = await service.getReplenishments();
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
            String(req.params.id)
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
            String(req.params.productId)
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
        const replenishment = await service.createReplenishment(input);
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
            input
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
            String(req.params.id)
        );
        res.status(200).json(replenishment);
    } catch (error) {
        next(error);
    }
}