// TODO: Replenishment schema
import { z } from 'zod';

export const createReplenishmentSchema = z.object({
    productId: z.string().uuid('Product ID must be a valid UUID'),
    recommendedQuantity: z
        .number()
        .int('Recommended quantity must be an integer')
        .min(1, 'Recommended quantity must be >= 1'),
    reason: z.string().optional(),
    status: z.string().min(1, 'Status must not be empty').optional(),
});

export const updateReplenishmentSchema = z.object({
    recommendedQuantity: z
        .number()
        .int('Recommended quantity must be an integer')
        .min(1, 'Recommended quantity must be >= 1')
        .optional(),
    reason: z.string().optional(),
    status: z.string().min(1, 'Status must not be empty').optional(),
});

export type CreateReplenishmentInput = z.infer<
    typeof createReplenishmentSchema
>;

export type UpdateReplenishmentInput = z.infer<
    typeof updateReplenishmentSchema
>;