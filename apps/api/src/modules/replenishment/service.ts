// TODO: Replenishment service
import type {
    NewReplenishment,
    Replenishment,
} from '../../db/schema';
import { NotFoundError } from '../../utils/errors';
import * as repository from './repository';

export async function getReplenishments(): Promise<Replenishment[]> {
    return repository.findAll();
}

export async function getReplenishmentById(
    id: string
): Promise<Replenishment> {
    const replenishment = await repository.findById(id);

    if (!replenishment) {
        throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    }

    return replenishment;
}

export async function getReplenishmentsByProductId(
    productId: string
): Promise<Replenishment[]> {
    return repository.findByProductId(productId);
}

export async function createReplenishment(
    data: NewReplenishment
): Promise<Replenishment> {
    return repository.create(data);
}

export async function updateReplenishment(
    id: string,
    data: Partial<NewReplenishment>
): Promise<Replenishment> {
    const existing = await repository.findById(id);

    if (!existing) {
        throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    }

    const replenishment = await repository.update(id, data);

    if (!replenishment) {
        throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    }

    return replenishment;
}

export async function deleteReplenishment(
    id: string
): Promise<Replenishment> {
    const existing = await repository.findById(id);

    if (!existing) {
        throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    }

    const replenishment = await repository.delete(id);

    if (!replenishment) {
        throw new NotFoundError(`Replenishment with ID '${id}' not found`);
    }

    return replenishment;
}