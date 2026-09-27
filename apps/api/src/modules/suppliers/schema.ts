// TODO: Suppliers schema
import { z } from 'zod';

export const createSupplierSchema = z.object({
  name: z.string().min(1, 'Name must not be empty'),
  email: z.string().email('Email must be valid').optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
});

export const updateSupplierSchema = z.object({
  name: z.string().min(1, 'Name must not be empty').optional(),
  email: z.string().email('Email must be valid').optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
});

export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
