import { z } from 'zod';
import { DEFAULT_DATABASE_PATH } from './database-path';
import { loadEnvironmentFiles } from './env-loader';
import { resolveJwtSecret } from './jwt-secret';

loadEnvironmentFiles();

export const DEFAULT_DATABASE_URL = DEFAULT_DATABASE_PATH;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z
    .string()
    .trim()
    .min(1, 'DATABASE_URL must not be empty')
    .default(DEFAULT_DATABASE_URL),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  JWT_SECRET: z.string().min(32).optional(),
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
  const invalidVariables = [
    ...new Set(_env.error.issues.map((issue) => issue.path.join('.')).filter(Boolean)),
  ];
  console.error(`Invalid environment variables: ${invalidVariables.join(', ')}`);
  throw new Error('Invalid environment variables');
}

export const env = {
  ..._env.data,
  JWT_SECRET: resolveJwtSecret(_env.data.NODE_ENV, _env.data.JWT_SECRET),
};
export type Env = typeof env;
