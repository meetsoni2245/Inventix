import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';
import { resolveDatabasePath } from '../config/database-path';
import { loadEnvironmentFiles } from '../config/env-loader';
import { getTestDbPath } from '../utils/test-db-guard';

loadEnvironmentFiles();

// Determine database path with safety checks
let dbPath: string;
if (process.env.NODE_ENV === 'test') {
  // Test mode: enforce the test database guard before opening the SQLite
  // connection. A missing or invalid DATABASE_URL aborts here instead of
  // silently falling back to the development database.
  dbPath = getTestDbPath();
} else if (process.env.DATABASE_URL !== undefined) {
  // Explicitly configured development/production database URL. Test-only
  // restrictions are never applied to ordinary development database URLs.
  dbPath = resolveDatabasePath(process.env.DATABASE_URL);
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
  databaseUrlConfigured: process.env.DATABASE_URL !== undefined,
});
sqlite.pragma('foreign_keys = ON');
export const db = drizzle(sqlite, { schema });
