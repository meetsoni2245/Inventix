import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { openPostgresTestDatabase } from '../src/db/postgres-test';

async function runTestDatabaseMigrations(): Promise<void> {
  const testDatabase = await openPostgresTestDatabase();
  try {
    await migrate(testDatabase.db, {
      migrationsFolder: resolve(__dirname, '..', 'drizzle', 'pg'),
    });
    console.log('PostgreSQL test database migrations completed successfully.');
  } finally {
    await testDatabase.close();
  }
}

runTestDatabaseMigrations().catch((error: unknown) => {
  console.error(
    'PostgreSQL test database migration failed:',
    error instanceof Error ? error.message : 'unknown error'
  );
  process.exitCode = 1;
});
