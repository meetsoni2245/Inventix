// TODO: Sales schema
import { z } from 'zod';

export const createSaleSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  quantity: z.number().int('Quantity must be an integer').min(1, 'Quantity must be >= 1'),
  soldAt: z
    .string()
    .optional()
    .refine(
      (value) => value === undefined || !isNaN(Date.parse(value)),
      { message: 'soldAt must be a valid date' }
    ),
});

export const updateSaleSchema = z.object({
  quantity: z
    .number()
    .int('Quantity must be an integer')
    .min(1, 'Quantity must be >= 1')
    .optional(),
  soldAt: z.string().optional(),
});

export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type UpdateSaleInput = z.infer<typeof updateSaleSchema>;
