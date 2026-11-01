import { z } from 'zod';

const optionalTrimmedString = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim() || null : value),
  z.string().nullable().optional()
);
const optionalEmail = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim() || null : value),
  z.union([z.string().email('Email must be valid'), z.null()]).optional()
);

export const createSupplierSchema = z.object({
  name: z.string().trim().min(1, 'Name must not be empty'),
  email: optionalEmail,
  phone: optionalTrimmedString,
  address: optionalTrimmedString,
});

export const updateSupplierSchema = z.object({
  name: z.string().trim().min(1, 'Name must not be empty').optional(),
  email: optionalEmail,
  phone: optionalTrimmedString,
  address: optionalTrimmedString,
});

export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
