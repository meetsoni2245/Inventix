import app from './app';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';
import {
  closePostgresPool,
  pgPool,
  withAdminAdvisoryLock,
} from './db/postgres';
import { bootstrapAdmin } from './startup/bootstrap-admin';

const PORT = process.env.PORT || 3000;
const POSTGRES_MIGRATION_LOCK_ID = 731941202;

async function start(): Promise<void> {
  await withAdminAdvisoryLock(POSTGRES_MIGRATION_LOCK_ID, async (adminDb) => {
    await migrate(adminDb, {
      migrationsFolder: resolve(__dirname, '../drizzle/pg'),
    });
    console.info('PostgreSQL migrations completed successfully.');
  });

  await pgPool.query('SELECT 1');
  await bootstrapAdmin();

  const server = app.listen(PORT, () => console.log(`Server is running on port ${PORT}`));
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`Received ${signal}; closing API connections.`);
    server.close((error) => {
      if (error) {
        console.error('HTTP server shutdown failed.');
        process.exitCode = 1;
      }
      void closePostgresPool().catch(() => {
        console.error('PostgreSQL pool shutdown failed.');
        process.exitCode = 1;
      });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch(async (error: unknown) => {
  console.error(
    'API startup failed before listening:',
    error instanceof Error ? error.message : 'unknown error'
  );
  await closePostgresPool().catch(() => undefined);
  process.exitCode = 1;
});
