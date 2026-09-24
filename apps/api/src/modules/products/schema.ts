import { z } from 'zod';

export const createProductSchema = z.object({
  name: z.string().min(1, 'Name must not be empty'),
  sku: z.string().min(1, 'SKU must not be empty'),
  unitPriceInCents: z
    .number()
    .int('Unit price must be an integer')
    .min(0, 'Unit price must be >= 0'),
  description: z.string().optional(),
  category: z.string().optional(),
  barcode: z.string().optional(),
});

export const updateProductSchema = z.object({
  name: z.string().min(1, 'Name must not be empty').optional(),
  sku: z.string().min(1, 'SKU must not be empty').optional(),
  unitPriceInCents: z
    .number()
    .int('Unit price must be an integer')
    .min(0, 'Unit price must be >= 0')
    .optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  barcode: z.string().optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
