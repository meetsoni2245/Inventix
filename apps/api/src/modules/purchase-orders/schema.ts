// TODO: Purchase-orders schema
import { z } from 'zod';

export const createPurchaseOrderSchema = z.object({
  supplierId: z.string().uuid('Supplier ID must be a valid UUID'),
  productId: z.string().uuid('Product ID must be a valid UUID'),
  quantity: z.number().int('Quantity must be an integer').min(1, 'Quantity must be >= 1'),
  unitPriceInCents: z
    .number()
    .int('Unit price must be an integer')
    .min(0, 'Unit price must be >= 0'),
  totalPriceInCents: z
    .number()
    .int('Total price must be an integer')
    .min(0, 'Total price must be >= 0'),
  status: z.string().min(1, 'Status must not be empty').optional(),
  orderedAt: z.string().optional(),
  expectedAt: z.string().optional(),
});

export const updatePurchaseOrderSchema = z.object({
  quantity: z
    .number()
    .int('Quantity must be an integer')
    .min(1, 'Quantity must be >= 1')
    .optional(),
  unitPriceInCents: z
    .number()
    .int('Unit price must be an integer')
    .min(0, 'Unit price must be >= 0')
    .optional(),
  totalPriceInCents: z
    .number()
    .int('Total price must be an integer')
    .min(0, 'Total price must be >= 0')
    .optional(),
  status: z.string().min(1, 'Status must not be empty').optional(),
  expectedAt: z.string().optional(),
});

export type CreatePurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;
export type UpdatePurchaseOrderInput = z.infer<typeof updatePurchaseOrderSchema>;
