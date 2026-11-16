import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.pg';
import { getDatabaseDriver } from './driver';
import { loadEnvironmentFiles } from '../config/env-loader';

loadEnvironmentFiles();

const databaseUrl = process.env.DATABASE_URL;
if (getDatabaseDriver(databaseUrl) !== 'postgres') {
  throw new Error(
    'The PostgreSQL database entrypoint requires DATABASE_URL to be a PostgreSQL connection URL.'
  );
}

export const pgPool = new Pool({
  connectionString: databaseUrl,
  max: 10,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
});
export const db: NodePgDatabase<typeof schema> = drizzle(pgPool, { schema });

export async function checkPostgresHealth(): Promise<boolean> {
  try {
    await pgPool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

export async function closePostgresPool(): Promise<void> {
  await pgPool.end();
}
