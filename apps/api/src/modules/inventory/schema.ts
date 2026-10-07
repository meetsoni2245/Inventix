// TODO: Inventory schema
import { z } from 'zod';

export const createInventorySchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  quantity: z.number().int('Quantity must be an integer').min(0, 'Quantity must be >= 0'),
  reservedQuantity: z
    .number()
    .int('Reserved quantity must be an integer')
    .min(0, 'Reserved quantity must be >= 0')
    .default(0),
  reorderLevel: z
    .number()
    .int('Reorder level must be an integer')
    .min(0, 'Reorder level must be >= 0'),
}).refine((data) => data.reservedQuantity <= data.quantity, {
  message: 'Reserved quantity cannot exceed quantity',
  path: ['reservedQuantity'],
});

export const updateInventorySchema = z.object({
  quantity: z
    .number()
    .int('Quantity must be an integer')
    .min(0, 'Quantity must be >= 0')
    .optional(),
  reservedQuantity: z
    .number()
    .int('Reserved quantity must be an integer')
    .min(0, 'Reserved quantity must be >= 0')
    .optional(),
  reorderLevel: z
    .number()
    .int('Reorder level must be an integer')
    .min(0, 'Reorder level must be >= 0')
    .optional(),
}).refine(
  (data) =>
    data.quantity === undefined ||
    data.reservedQuantity === undefined ||
    data.reservedQuantity <= data.quantity,
  {
    message: 'Reserved quantity cannot exceed quantity',
    path: ['reservedQuantity'],
  }
);

export type CreateInventoryInput = z.infer<typeof createInventorySchema>;
export type UpdateInventoryInput = z.infer<typeof updateInventorySchema>;
