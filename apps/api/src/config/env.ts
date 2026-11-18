import { z } from 'zod';
import { DEFAULT_DATABASE_PATH } from './database-path';
import { loadEnvironmentFiles } from './env-loader';
import { resolveJwtSecret } from './jwt-secret';
import { resolveAiServiceSecret } from './ai-service-secret';
import { emptyOptionalEnvironmentValue } from './env-values';

// Load .env files only when not in test mode to avoid leaking environment variables into isolated test processes.
if (process.env.NODE_ENV !== 'test') {
  loadEnvironmentFiles();
}

export const DEFAULT_DATABASE_URL = DEFAULT_DATABASE_PATH;

const optionalNonEmptyString = z.preprocess(
  emptyOptionalEnvironmentValue,
  z.string().trim().min(1).optional()
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: optionalNonEmptyString,
  ADMIN_DATABASE_URL: optionalNonEmptyString,
  SQL_HOST: optionalNonEmptyString,
  SQL_DB_NAME: optionalNonEmptyString,
  SQL_USER: optionalNonEmptyString,
  SQL_PASSWORD: optionalNonEmptyString,
  SQL_ADMIN_USER: optionalNonEmptyString,
  SQL_ADMIN_PASSWORD: optionalNonEmptyString,
  SQL_SSL: z.preprocess(
    emptyOptionalEnvironmentValue,
    z
      .string()
      .trim()
      .regex(/^(true|false)$/, 'SQL_SSL must be "true" or "false"')
      .optional()
  ),
  SQL_SSL_CA: optionalNonEmptyString,
  SQL_SSL_CERT: optionalNonEmptyString,
  SQL_SSL_KEY: optionalNonEmptyString,
  SQL_SSL_REJECT_UNAUTHORIZED: z.preprocess(
    emptyOptionalEnvironmentValue,
    z
      .string()
      .trim()
      .regex(/^(true|false)$/, 'SQL_SSL_REJECT_UNAUTHORIZED must be "true" or "false"')
      .optional()
  ),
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
  AI_SERVICE_JWT_SECRET: z.preprocess(
    emptyOptionalEnvironmentValue,
    z.string().min(32).optional()
  ),
  AI_SERVICE_JWT_SECRET_FILE: z.preprocess(
    emptyOptionalEnvironmentValue,
    z.string().trim().min(1).optional()
  ),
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

const cloudSqlRuntimeValues = [
  _env.data.SQL_HOST,
  _env.data.SQL_DB_NAME,
  _env.data.SQL_USER,
  _env.data.SQL_PASSWORD,
];
const hasAnyCloudSqlRuntime = cloudSqlRuntimeValues.some((value) => value !== undefined);
const hasCompleteCloudSqlRuntime = cloudSqlRuntimeValues.every((value) => value !== undefined);

if (hasAnyCloudSqlRuntime && !hasCompleteCloudSqlRuntime) {
  console.error(
    'Invalid environment variables: Cloud SQL requires SQL_HOST, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD'
  );
  throw new Error('Invalid environment variables');
}

const hasAnyCloudSqlAdmin =
  _env.data.SQL_ADMIN_USER !== undefined || _env.data.SQL_ADMIN_PASSWORD !== undefined;
const hasCompleteCloudSqlAdmin =
  _env.data.SQL_ADMIN_USER !== undefined && _env.data.SQL_ADMIN_PASSWORD !== undefined;

if (hasAnyCloudSqlAdmin && !hasCompleteCloudSqlAdmin) {
  console.error(
    'Invalid environment variables: set both SQL_ADMIN_USER and SQL_ADMIN_PASSWORD for Cloud SQL migrations'
  );
  throw new Error('Invalid environment variables');
}

if (
  _env.data.NODE_ENV === 'production' &&
  hasCompleteCloudSqlRuntime &&
  !hasCompleteCloudSqlAdmin
) {
  console.error(
    'Invalid environment variables: Cloud SQL in production requires separate SQL_ADMIN_USER and SQL_ADMIN_PASSWORD for migrations'
  );
  throw new Error('Invalid environment variables');
}

if (
  _env.data.NODE_ENV === 'production' &&
  _env.data.SQL_USER !== undefined &&
  _env.data.SQL_ADMIN_USER !== undefined &&
  _env.data.SQL_USER === _env.data.SQL_ADMIN_USER
) {
  console.error(
    'Invalid environment variables: SQL_USER and SQL_ADMIN_USER must be separate accounts in production'
  );
  throw new Error('Invalid environment variables');
}

if (_env.data.NODE_ENV === 'production' && _env.data.SQL_SSL === 'false') {
  console.error('Invalid environment variables: SQL_SSL cannot be "false" in production');
  throw new Error('Invalid environment variables');
}

if (_env.data.NODE_ENV === 'production' && _env.data.SQL_SSL_REJECT_UNAUTHORIZED === 'false') {
  console.error(
    'Invalid environment variables: SQL_SSL_REJECT_UNAUTHORIZED cannot be "false" in production'
  );
  throw new Error('Invalid environment variables');
}

const hasCert = _env.data.SQL_SSL_CERT !== undefined;
const hasKey = _env.data.SQL_SSL_KEY !== undefined;
if ((hasCert && !hasKey) || (!hasCert && hasKey)) {
  console.error(
    'Invalid environment variables: SQL_SSL_CERT and SQL_SSL_KEY must both be set when configuring client certificates'
  );
  throw new Error('Invalid environment variables');
}

if (
  _env.data.ADMIN_DATABASE_URL !== undefined &&
  !/^postgres(?:ql)?:\/\//i.test(_env.data.ADMIN_DATABASE_URL)
) {
  console.error(
    'Invalid environment variables: ADMIN_DATABASE_URL must be a PostgreSQL connection URL'
  );
  throw new Error('Invalid environment variables');
}

if (
  _env.data.NODE_ENV === 'production' &&
  _env.data.DATABASE_URL !== undefined &&
  _env.data.ADMIN_DATABASE_URL !== undefined &&
  _env.data.DATABASE_URL === _env.data.ADMIN_DATABASE_URL
) {
  console.error(
    'Invalid environment variables: DATABASE_URL and ADMIN_DATABASE_URL must be separate in production'
  );
  throw new Error('Invalid environment variables');
}

const hasPostgresDatabaseUrl =
  _env.data.DATABASE_URL !== undefined && /^postgres(?:ql)?:\/\//i.test(_env.data.DATABASE_URL);

if (_env.data.NODE_ENV !== 'test' && !hasCompleteCloudSqlRuntime && !hasPostgresDatabaseUrl) {
  console.error(
    'Invalid environment variables: PostgreSQL configuration requires SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD or a PostgreSQL DATABASE_URL'
  );
  throw new Error('Invalid environment variables');
}

if (Boolean(_env.data.BOOTSTRAP_ADMIN_EMAIL) !== Boolean(_env.data.BOOTSTRAP_ADMIN_PASSWORD)) {
  console.error('Invalid environment variables: set both BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD');
  throw new Error('Invalid environment variables');
}

let resolvedJwtSecret: string;
try {
  resolvedJwtSecret = resolveJwtSecret(_env.data.NODE_ENV, _env.data.JWT_SECRET);
} catch {
  console.error('Invalid environment variables: JWT_SECRET');
  throw new Error('Invalid environment variables');
}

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
