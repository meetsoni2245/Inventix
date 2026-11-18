import { z } from 'zod';

const purchaseOrderStatusSchema = z.enum([
  'draft',
  'pending',
  'partially_received',
  'received',
  'cancelled',
]);

export const createPurchaseOrderItemSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  orderedQuantity: z.number().int().min(1, 'Ordered quantity must be >= 1'),
  unitPriceInCents: z.number().int().min(0, 'Unit price must be >= 0'),
});

export const createPurchaseOrderSchema = z.object({
  supplierId: z.string().uuid('Supplier ID must be a valid UUID'),
  items: z.array(createPurchaseOrderItemSchema).min(1, 'At least one purchase order item is required'),
  status: purchaseOrderStatusSchema.optional(),
  orderedAt: z.string().optional(),
  expectedAt: z.string().optional(),
}).superRefine((input, context) => {
  const productIds = new Set<string>();
  for (const [index, item] of input.items.entries()) {
    if (productIds.has(item.productId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'productId'],
        message: 'A product may appear only once in a purchase order',
      });
    }
    productIds.add(item.productId);
  }
});

export const updatePurchaseOrderSchema = z.object({
  quantity: z.number().int().min(1).optional(),
  unitPriceInCents: z.number().int().min(0).optional(),
  totalPriceInCents: z.number().int().min(0).optional(),
  status: purchaseOrderStatusSchema.optional(),
  expectedAt: z.string().optional(),
});

export const receivePurchaseOrderItemSchema = z.object({
  purchaseOrderItemId: z.string().uuid('Purchase order item ID must be a valid UUID'),
  acceptedQuantity: z.number().int().min(0),
  rejectedQuantity: z.number().int().min(0),
}).refine((item) => item.acceptedQuantity + item.rejectedQuantity > 0, {
  message: 'At least one received or rejected unit is required',
  path: ['acceptedQuantity'],
});

export const receivePurchaseOrderSchema = z.object({
  items: z.array(receivePurchaseOrderItemSchema).min(1, 'At least one receipt item is required'),
}).superRefine((input, context) => {
  const itemIds = new Set<string>();
  for (const [index, item] of input.items.entries()) {
    if (itemIds.has(item.purchaseOrderItemId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'purchaseOrderItemId'],
        message: 'A purchase order item may appear only once per receipt',
      });
    }
    itemIds.add(item.purchaseOrderItemId);
  }
});

export const postgresUpdatePurchaseOrderSchema = updatePurchaseOrderSchema.extend({
  supplierId: z.string().uuid('Supplier ID must be a valid UUID').optional(),
  productId: z.string().uuid('Product ID must be a valid UUID').optional(),
  expectedAt: z.string().nullable().optional(),
});

export const postgresReceivePurchaseOrderSchema = z
  .object({
    items: z
      .array(receivePurchaseOrderItemSchema)
      .min(1, 'At least one receipt item is required')
      .optional(),
    locationId: z.string().uuid('Location ID must be a valid UUID').optional(),
    deliveryNumber: z
      .number()
      .int()
      .min(1, 'Delivery number must be >= 1')
      .max(2_147_483_647, 'Delivery number is outside the supported range')
      .optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (!input.items) return;
    const itemIds = new Set<string>();
    for (const [index, item] of input.items.entries()) {
      if (itemIds.has(item.purchaseOrderItemId)) {
        context.addIssue({
          code: 'custom',
          path: ['items', index, 'purchaseOrderItemId'],
          message: 'A purchase order item may appear only once per receipt',
        });
      }
      itemIds.add(item.purchaseOrderItemId);
    }
  });

export type CreatePurchaseOrderInput = z.infer<typeof createPurchaseOrderSchema>;
export type CreatePurchaseOrderItemInput = z.infer<typeof createPurchaseOrderItemSchema>;
export type UpdatePurchaseOrderInput = z.infer<typeof updatePurchaseOrderSchema>;
export type ReceivePurchaseOrderInput = z.infer<typeof receivePurchaseOrderSchema>;
export type PostgresUpdatePurchaseOrderInput = z.infer<typeof postgresUpdatePurchaseOrderSchema>;
export type PostgresReceivePurchaseOrderInput = z.infer<typeof postgresReceivePurchaseOrderSchema>;
