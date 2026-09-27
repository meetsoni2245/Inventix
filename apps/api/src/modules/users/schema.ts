// TODO: Users schema
import { z } from 'zod';

export const updateUserSchema = z.object({
  name: z.string().min(1, 'Name must not be empty').optional(),
  role: z.string().min(1, 'Role must not be empty').optional(),
});

export type UpdateUserInput = z.infer<typeof updateUserSchema>;
