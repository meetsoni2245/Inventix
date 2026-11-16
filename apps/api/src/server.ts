import app from './app';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';
import { db, pgPool } from './db/postgres';
import { bootstrapAdmin } from './startup/bootstrap-admin';

const PORT = process.env.PORT || 3000;

async function start(): Promise<void> {
  const lock = await pgPool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [731941202]);
    await migrate(db, { migrationsFolder: resolve(__dirname, '../drizzle/pg') });
    console.info('PostgreSQL migrations completed successfully.');
    await bootstrapAdmin();
  } finally {
    try { await lock.query('SELECT pg_advisory_unlock($1)', [731941202]); }
    finally { lock.release(); }
  }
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
      void pgPool.end().catch(() => {
        console.error('PostgreSQL pool shutdown failed.');
        process.exitCode = 1;
      });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch(async (error: unknown) => {
  console.error('API startup failed before listening:', error instanceof Error ? error.message : 'unknown error');
  await pgPool.end().catch(() => undefined);
  process.exitCode = 1;
});
