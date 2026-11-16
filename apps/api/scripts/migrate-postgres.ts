import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, closePostgresPool } from '../src/db/postgres';

async function runMigration(): Promise<void> {
  try {
    await migrate(db, {
      migrationsFolder: resolve(__dirname, '..', 'drizzle', 'pg'),
    });
    console.log('PostgreSQL migrations completed successfully.');
  } finally {
    await closePostgresPool();
  }
}

runMigration().catch((error: unknown) => {
  if (error instanceof Error) {
    console.error('PostgreSQL migration failed:', error.message);
  } else {
    console.error('PostgreSQL migration failed due to an unknown error.');
  }
  process.exitCode = 1;
});
