import { z } from 'zod';
import { DEFAULT_DATABASE_PATH } from './database-path';
import { loadEnvironmentFiles } from './env-loader';
import { resolveJwtSecret } from './jwt-secret';
import { resolveAiServiceSecret } from './ai-service-secret';
import { emptyOptionalEnvironmentValue } from './env-values';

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
  BOOTSTRAP_ADMIN_EMAIL: z.preprocess(
    emptyOptionalEnvironmentValue,
    z.string().trim().email().optional()
  ),
  BOOTSTRAP_ADMIN_PASSWORD: z.preprocess(
    emptyOptionalEnvironmentValue,
    z.string().min(12).optional()
  ),
  JWT_EXPIRES_IN: z.string().min(1, 'JWT_EXPIRES_IN must not be empty').default('8h'),
  AI_SERVICE_URL: z
    .string()
    .url('AI_SERVICE_URL must be a valid URL')
    .default('http://localhost:8000'),
  AI_SERVICE_JWT_SECRET: z.string().min(32).optional(),
  AI_SERVICE_JWT_SECRET_FILE: z.string().trim().min(1).optional(),
  AI_SERVICE_JWT_ISSUER: z.string().trim().min(1).default('inventix-api'),
  AI_SERVICE_JWT_AUDIENCE: z.string().trim().min(1).default('inventix-ai-service'),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  AI_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  AI_USER_REQUESTS_PER_WINDOW: z.coerce.number().int().positive().default(30),
  AI_ORGANIZATION_REQUESTS_PER_WINDOW: z.coerce.number().int().positive().default(120),
  AI_ORGANIZATION_CONCURRENT_REQUESTS: z.coerce.number().int().positive().default(4),
});

const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  const invalidVariables = [
    ...new Set(_env.error.issues.map((issue) => issue.path.join('.')).filter(Boolean)),
  ];
  console.error(`Invalid environment variables: ${invalidVariables.join(', ')}`);
  throw new Error('Invalid environment variables');
}

if (_env.data.NODE_ENV === 'production' && !/^postgres(?:ql)?:\/\//i.test(_env.data.DATABASE_URL)) {
  console.error('Invalid environment variables: DATABASE_URL must be a PostgreSQL connection URL in production');
  throw new Error('Invalid environment variables');
}
if (Boolean(_env.data.BOOTSTRAP_ADMIN_EMAIL) !== Boolean(_env.data.BOOTSTRAP_ADMIN_PASSWORD)) {
  console.error('Invalid environment variables: set both BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD');
  throw new Error('Invalid environment variables');
}

const resolvedJwtSecret = resolveJwtSecret(_env.data.NODE_ENV, _env.data.JWT_SECRET);
let resolvedAiServiceSecret: string | undefined;
try {
  resolvedAiServiceSecret = resolveAiServiceSecret(
    _env.data.AI_SERVICE_JWT_SECRET,
    _env.data.AI_SERVICE_JWT_SECRET_FILE
  );
} catch {
  console.error('Invalid environment variables: AI_SERVICE_JWT_SECRET');
  throw new Error('Invalid environment variables');
}
if (_env.data.NODE_ENV === 'production' && !resolvedAiServiceSecret) {
  console.error('Invalid environment variables: AI_SERVICE_JWT_SECRET');
  throw new Error('Invalid environment variables');
}
if (resolvedAiServiceSecret && resolvedAiServiceSecret === resolvedJwtSecret) {
  console.error('Invalid environment variables: AI_SERVICE_JWT_SECRET');
  throw new Error('Invalid environment variables');
}

export const env = {
  ..._env.data,
  JWT_SECRET: resolvedJwtSecret,
  AI_SERVICE_JWT_SECRET: resolvedAiServiceSecret,
};
export type Env = typeof env;
