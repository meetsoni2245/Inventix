import { z } from 'zod';

export const returnStatuses = ['pending', 'approved', 'rejected', 'received'] as const;
export const returnStatusSchema = z.enum(returnStatuses);

const returnLineSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  quantity: z.number().int().min(1, 'Quantity must be >= 1'),
});

const returnBatchSchema = z.object({
  items: z.array(returnLineSchema).min(1, 'At least one return item is required'),
  reason: z.string().optional(),
  status: returnStatusSchema.optional(),
  returnedAt: z.string().optional(),
}).superRefine((input, context) => {
  const productIds = new Set<string>();
  input.items.forEach((item, index) => {
    if (productIds.has(item.productId)) {
      context.addIssue({ code: 'custom', path: ['items', index, 'productId'], message: 'A product may appear only once per return' });
    }
    productIds.add(item.productId);
  });
});

const singleReturnSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  quantity: z.number().int().min(1, 'Quantity must be >= 1'),
  reason: z.string().optional(),
  status: returnStatusSchema.optional(),
  returnedAt: z.string().optional(),
});

export const createReturnSchema = z.union([returnBatchSchema, singleReturnSchema]);

export const updateReturnSchema = z.object({
  quantity: z.number().int().min(1, 'Quantity must be >= 1').optional(),
  reason: z.string().optional(),
  status: returnStatusSchema.optional(),
  returnedAt: z.string().optional(),
});

export type CreateReturnInput = z.infer<typeof createReturnSchema>;
export type UpdateReturnInput = z.infer<typeof updateReturnSchema>;
