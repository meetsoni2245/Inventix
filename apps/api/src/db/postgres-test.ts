import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import * as schema from './schema.pg';
import {
  assertPostgresTestDatabaseIdentity,
  resolvePostgresTestDatabaseUrl,
} from '../utils/pg-test-guard';

export type PostgresTestDatabase = NodePgDatabase<typeof schema>;

/**
 * Open the production PostgreSQL adapter against the explicitly named test DB.
 * Dynamic import is intentional: DATABASE_URL must be set before postgres.ts
 * evaluates its module-level pool configuration.
 */
export async function openPostgresTestDatabase(): Promise<{
  db: PostgresTestDatabase;
  pool: Pool;
  close: () => Promise<void>;
}> {
  const connectionString = resolvePostgresTestDatabaseUrl();
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = connectionString;

  let closePool: (() => Promise<void>) | undefined;
  try {
    const { db, pgPool, closePostgresPool } = await import('./postgres.js');
    closePool = closePostgresPool;
    await assertPostgresTestDatabaseIdentity(pgPool);

    let closed = false;
    return {
      db,
      pool: pgPool,
      async close() {
        if (closed) return;
        closed = true;
        try {
          await closePostgresPool();
        } finally {
          if (previousDatabaseUrl === undefined) {
            delete process.env.DATABASE_URL;
          } else {
            process.env.DATABASE_URL = previousDatabaseUrl;
          }
        }
      },
    };
  } catch (error) {
    if (closePool) await closePool().catch(() => undefined);
    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    throw error;
  }
}
