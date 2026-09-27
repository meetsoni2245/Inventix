// TODO: Returns schema
import { z } from 'zod';

export const createReturnSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  quantity: z.number().int('Quantity must be an integer').min(1, 'Quantity must be >= 1'),
  reason: z.string().optional(),
  status: z.string().min(1, 'Status must not be empty').optional(),
  returnedAt: z.string().optional(),
});

export const updateReturnSchema = z.object({
  quantity: z
    .number()
    .int('Quantity must be an integer')
    .min(1, 'Quantity must be >= 1')
    .optional(),
  reason: z.string().optional(),
  status: z.string().min(1, 'Status must not be empty').optional(),
  returnedAt: z.string().optional(),
});

export type CreateReturnInput = z.infer<typeof createReturnSchema>;
export type UpdateReturnInput = z.infer<typeof updateReturnSchema>;
