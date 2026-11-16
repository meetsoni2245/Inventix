import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';
import { getDatabaseDriver } from './driver';
import { resolveDatabasePath } from '../config/database-path';
import { loadEnvironmentFiles } from '../config/env-loader';
import { getTestDbPath } from '../utils/test-db-guard';

loadEnvironmentFiles();

const configuredDatabaseUrl = process.env.DATABASE_URL;
if (getDatabaseDriver(configuredDatabaseUrl) === 'postgres') {
  throw new Error(
    'PostgreSQL DATABASE_URL cannot use the SQLite archive entrypoint. Import the typed PostgreSQL database entrypoint from ./postgres after the consuming module has migrated to the PostgreSQL schema.'
  );
}

// This entrypoint is intentionally SQLite-only. It is used by the current
// archive/test modules, which depend on synchronous better-sqlite3 semantics.
// PostgreSQL runtime code must import ./postgres instead.
let dbPath: string;
if (process.env.NODE_ENV === 'test') {
  // Test mode: enforce the test database guard before opening the SQLite
  // connection. A missing or invalid DATABASE_URL aborts here instead of
  // silently falling back to the development database.
  dbPath = getTestDbPath();
} else if (configuredDatabaseUrl !== undefined) {
  // Explicitly configured SQLite development database URL.
  dbPath = resolveDatabasePath(configuredDatabaseUrl);
} else {
  // Default development database. Keep the existing repository-level path
  // independent of the shell cwd and consistent with the guard and seeder.
  dbPath = resolveDatabasePath();
}

const dbDir = path.dirname(dbPath);

if (dbDir && dbDir !== '.' && !fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

export const sqlite = new Database(dbPath);
console.log('[DB DIAGNOSTIC]', {
  databasePath: dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath),
  nodeEnv: process.env.NODE_ENV,
  databaseUrlConfigured: configuredDatabaseUrl !== undefined,
  driver: 'sqlite',
});
sqlite.pragma('foreign_keys = ON');

export const db: BetterSQLite3Database<typeof schema> = drizzle(sqlite, { schema });
