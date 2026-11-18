import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closePostgresPool, withAdminAdvisoryLock } from '../src/db/postgres';

const POSTGRES_MIGRATION_LOCK_ID = 731941202;

async function runMigration(): Promise<void> {
  try {
    await withAdminAdvisoryLock(POSTGRES_MIGRATION_LOCK_ID, async (adminDb) => {
      await migrate(adminDb, {
        migrationsFolder: resolve(__dirname, '..', 'drizzle', 'pg'),
      });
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
