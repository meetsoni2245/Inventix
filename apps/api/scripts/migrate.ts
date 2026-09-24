import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'fs';
import path from 'path';

const dbPath = process.env.DATABASE_URL || '../../database/inventix.db';
const dbDir = path.dirname(dbPath);

if (dbDir && dbDir !== '.' && !fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

try {
  const sqlite = new Database(dbPath);
  const db = drizzle(sqlite);

  migrate(db, { migrationsFolder: './drizzle' });

  console.log('Database migration completed successfully.');
  sqlite.close();
} catch (error) {
  console.error('Migration failed:', error);
  process.exit(1);
}
