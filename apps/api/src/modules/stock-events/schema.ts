import { z } from 'zod';

export const createStockEventSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  eventType: z.enum(['STOCK_IN', 'STOCK_OUT']),
  quantity: z.number().int('Quantity must be an integer').min(1, 'Quantity must be >= 1'),
  reason: z.string().optional(),
});

export type CreateStockEventInput = z.infer<typeof createStockEventSchema>;
