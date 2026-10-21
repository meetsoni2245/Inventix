import dotenv from 'dotenv';
import { z } from 'zod';

// Load environment variables from .env file into process.env if present
dotenv.config();

export const DEFAULT_DATABASE_URL = '../../database/inventix.db';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default(DEFAULT_DATABASE_URL),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET must be at least 32 characters')
    .default('inventix-development-secret-change-me-32chars'),
  JWT_EXPIRES_IN: z
    .string()
    .min(1, 'JWT_EXPIRES_IN must not be empty')
    .default('8h'),
  AI_SERVICE_URL: z
    .string()
    .url('AI_SERVICE_URL must be a valid URL')
    .default('http://localhost:8000'),
});


const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  console.error('Invalid environment variables:', _env.error.format());
  throw new Error('Invalid environment variables');
}

export const env = _env.data;
export type Env = z.infer<typeof envSchema>;
