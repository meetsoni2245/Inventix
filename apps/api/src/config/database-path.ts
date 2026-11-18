import path from 'node:path';

export const API_ROOT = path.resolve(__dirname, '..', '..');
export const REPO_ROOT = path.resolve(API_ROOT, '..', '..');
export const API_ENV_PATH = path.resolve(API_ROOT, '.env');
export const ROOT_ENV_PATH = path.resolve(REPO_ROOT, '.env');
export const API_SCHEMA_PATH = path.resolve(API_ROOT, 'src', 'db', 'schema.ts');
export const API_PG_SCHEMA_PATH = path.resolve(API_ROOT, 'src', 'db', 'schema.pg.ts');
export const DRIZZLE_MIGRATIONS_PATH = path.resolve(API_ROOT, 'drizzle');
export const DRIZZLE_OUTPUT_PATH = path.resolve(API_ROOT, 'drizzle');
export const DRIZZLE_PG_MIGRATIONS_PATH = path.resolve(API_ROOT, 'drizzle', 'pg');
export const DRIZZLE_PG_OUTPUT_PATH = path.resolve(API_ROOT, 'drizzle', 'pg');

export const DEFAULT_DATABASE_PATH = path.resolve(REPO_ROOT, 'database', 'inventix.db');

export function resolveDatabasePath(databaseUrl?: string): string {
  if (databaseUrl === undefined) {
    return DEFAULT_DATABASE_PATH;
  }

  const trimmed = databaseUrl.trim();
  if (!trimmed) {
    throw new Error('DATABASE_URL must not be empty.');
  }
  if (trimmed.includes('\0')) {
    throw new Error('DATABASE_URL must not contain a null character.');
  }

  return path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(REPO_ROOT, trimmed);
}

export function resolveOptionalDatabasePath(databaseUrl?: string): string | undefined {
  return databaseUrl === undefined ? undefined : resolveDatabasePath(databaseUrl);
}
