import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';
import {
  DEFAULT_DATABASE_PATH,
  getTestDbPath,
} from '../utils/test-db-guard';

// Explicitly established base directories, derived from this file's location
// (<repo>/apps/api/src/db/index.ts), so path resolution never depends on the
// shell's current working directory.
//
// API_ROOT  = <repo>/apps/api in both source (<api>/src/db) and compiled
//             (<api>/dist/db) execution.
// REPO_ROOT = <repo>
const API_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(API_ROOT, '..', '..');

function resolveDatabasePath(url: string): string {
  const trimmed = url.trim();
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(REPO_ROOT, trimmed);
}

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
  dbPath = DEFAULT_DATABASE_PATH;
}

const dbDir = path.dirname(dbPath);

if (dbDir && dbDir !== '.' && !fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

export const sqlite = new Database(dbPath);
sqlite.pragma('foreign_keys = ON');
export const db = drizzle(sqlite, { schema });
