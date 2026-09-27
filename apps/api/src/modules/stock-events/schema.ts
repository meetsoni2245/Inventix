// TODO: Stock-events schema
import { z } from 'zod';

export const createStockEventSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  eventType: z.string().min(1, 'Event type must not be empty'),
  quantity: z.number().int('Quantity must be an integer').min(1, 'Quantity must be >= 1'),
  reason: z.string().optional(),
});

export type CreateStockEventInput = z.infer<typeof createStockEventSchema>;
