// TODO: Users schema
import { z } from 'zod';

export const updateUserSchema = z
  .object({
    name: z.string().min(1, 'Name must not be empty').optional(),
  })
  .strict();

export type UpdateUserInput = z.infer<typeof updateUserSchema>;
