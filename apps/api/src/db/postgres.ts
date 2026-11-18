import fs from 'node:fs';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.pg';
import { getDatabaseDriver, hasCompleteCloudSqlConfig } from './driver';
import { loadEnvironmentFiles } from '../config/env-loader';

if (process.env.NODE_ENV !== 'test') {
  loadEnvironmentFiles();
}

function readTrimmedEnv(key: string): string | undefined {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

export interface CloudSqlRuntimeConfig {
  host: string;
  database: string;
  user: string;
  password: string;
}

export function resolveCloudSqlRuntimeConfig(): CloudSqlRuntimeConfig | undefined {
  const host = readTrimmedEnv('SQL_HOST');
  const database = readTrimmedEnv('SQL_DB_NAME');
  const user = readTrimmedEnv('SQL_USER');
  const password = readTrimmedEnv('SQL_PASSWORD');

  const values = [host, database, user, password];
  const anySet = values.some((value) => value !== undefined);
  const allSet = values.every((value) => value !== undefined);

  if (anySet && !allSet) {
    throw new Error(
      'Incomplete Cloud SQL configuration: SQL_HOST, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD are all required.'
    );
  }

  if (!allSet) {
    return undefined;
  }

  return {
    host: host!,
    database: database!,
    user: user!,
    password: password!,
  };
}

export function isLocalHost(host?: string): boolean {
  if (!host) return false;
  const normalized = host.toLowerCase().trim();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized.startsWith('/')
  );
}

export interface SslOptions {
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  rejectUnauthorized?: boolean;
}

/**
 * Build the PostgreSQL TLS/SSL configuration for a pool.
 *
 * Cloud SQL requires SSL/TLS for direct TCP connections. When connecting
 * via the Cloud SQL Auth Proxy on localhost/127.0.0.1 or unix socket, or
 * local Docker PostgreSQL, unencrypted local TCP is used because the proxy
 * or local environment manages encryption.
 *
 * Security rules:
 * 1. In production, SQL_SSL cannot be set to 'false'.
 * 2. In production, SQL_SSL_REJECT_UNAUTHORIZED cannot be set to 'false'.
 * 3. In production, remote connections must never have TLS disabled or certificate verification bypassed.
 * 4. Local connections (localhost/127.0.0.1/unix socket) default to unencrypted local communication
 *    for Cloud SQL Auth Proxy / local Docker, but can enable TLS explicitly with SQL_SSL=true or SQL_SSL_CA.
 * 5. Incomplete client certificate/key configurations (providing SQL_SSL_CERT without SQL_SSL_KEY,
 *    or vice versa) are strictly rejected.
 * 6. Credentials are never logged or included in configuration objects.
 */
export function buildSslConfig(targetHost?: string): boolean | SslOptions {
  const explicitSsl = readTrimmedEnv('SQL_SSL');
  const sslCa = readTrimmedEnv('SQL_SSL_CA');
  const sslCert = readTrimmedEnv('SQL_SSL_CERT');
  const sslKey = readTrimmedEnv('SQL_SSL_KEY');
  const rejectUnauthorizedEnv = readTrimmedEnv('SQL_SSL_REJECT_UNAUTHORIZED');
  const isProduction = readTrimmedEnv('NODE_ENV') === 'production';

  // 1. In production, SSL cannot be disabled.
  if (isProduction && explicitSsl === 'false') {
    throw new Error(
      'SQL_SSL cannot be set to "false" in production. Encrypted TLS connection is required.'
    );
  }

  // 2. Validate client certificate/key completeness.
  if ((sslCert && !sslKey) || (!sslCert && sslKey)) {
    throw new Error(
      'Incomplete client certificate configuration: SQL_SSL_CERT and SQL_SSL_KEY must both be provided.'
    );
  }

  // In non-production, explicit SQL_SSL=false disables SSL.
  if (explicitSsl === 'false') {
    return false;
  }

  // If host is verified as local (localhost, 127.0.0.1, ::1, or unix socket),
  // and SSL is not explicitly requested via SQL_SSL=true, SQL_SSL_CA, or client certificates,
  // allow unencrypted connection for local Docker or Cloud SQL Auth Proxy sidecar.
  if (explicitSsl !== 'true' && !sslCa && !sslCert && isLocalHost(targetHost)) {
    return false;
  }

  // In production, certificate verification cannot be disabled.
  if (isProduction && rejectUnauthorizedEnv === 'false') {
    throw new Error(
      'SQL_SSL_REJECT_UNAUTHORIZED cannot be set to "false" in production. Server certificate verification is required.'
    );
  }

  const rejectUnauthorized = rejectUnauthorizedEnv !== 'false';
  const sslOptions: SslOptions = { rejectUnauthorized };

  if (sslCa) {
    try {
      sslOptions.ca = fs.readFileSync(sslCa);
    } catch {
      throw new Error(`Unable to read SSL CA certificate from ${sslCa}`);
    }
  }

  if (sslCert) {
    try {
      sslOptions.cert = fs.readFileSync(sslCert);
    } catch {
      throw new Error(`Unable to read SSL client certificate from ${sslCert}`);
    }
  }

  if (sslKey) {
    try {
      sslOptions.key = fs.readFileSync(sslKey);
    } catch {
      throw new Error(`Unable to read SSL client key from ${sslKey}`);
    }
  }

  if (!sslOptions.ca && !sslOptions.cert && !sslOptions.key) {
    return rejectUnauthorized ? true : { rejectUnauthorized: false };
  }

  return sslOptions;
}

function extractHostFromConnectionString(connectionString: string): string | undefined {
  try {
    const url = new URL(connectionString);
    if (url.hostname) {
      return url.hostname;
    }
    const hostParam = url.searchParams.get('host');
    if (hostParam) {
      return hostParam;
    }
  } catch {
    // URL parsing failed or unsupported connection string format
  }
  return undefined;
}

/**
 * Build a `pg.PoolConfig` for either a host-based (Cloud SQL) connection or a
 * connection string. Host-based and connection-string configurations consistently
 * respect TLS and certificate requirements.
 */

export function buildPoolConfig(options: {
  host?: string;
  database?: string;
  user?: string;
  password?: string;
  connectionString?: string;
  max: number;
}): PoolConfig {
  const isProduction = readTrimmedEnv('NODE_ENV') === 'production';

  if (options.connectionString) {
    const targetHost =
      options.host || extractHostFromConnectionString(options.connectionString);

    // Reject SSL-disabled remote PostgreSQL connections in production.
    if (isProduction && !isLocalHost(targetHost)) {
      let sslmode: string | null = null;

      try {
        const url = new URL(options.connectionString);
        sslmode = url.searchParams.get('sslmode');
      } catch {
        // URL parsing failed. Continue with the normal SSL configuration.
      }

      if (sslmode === 'disable') {
        throw new Error(
          'In production, connection strings cannot disable SSL (sslmode=disable) for remote databases.'
        );
      }
    }

    const sslConfig = buildSslConfig(targetHost);

    return {
      connectionString: options.connectionString,
      max: options.max,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      ssl: sslConfig,
    };
  }

  const sslConfig = buildSslConfig(options.host);

  return {
    host: options.host,
    database: options.database,
    user: options.user,
    password: options.password,
    max: options.max,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    ssl: sslConfig,
  };
}

let appPool: Pool | undefined = undefined;
let appDb: NodePgDatabase<typeof schema> | undefined = undefined;


export function getPgPool(): Pool {
  if (!appPool) {
    const cloudSqlRuntime = resolveCloudSqlRuntimeConfig();
    const databaseUrl = readTrimmedEnv('DATABASE_URL');

    if (getDatabaseDriver(databaseUrl, cloudSqlRuntime) !== 'postgres') {
      throw new Error(
        'PostgreSQL database initialization requires valid Cloud SQL credentials or a PostgreSQL DATABASE_URL.'
      );
    }

    const appPoolConfig = hasCompleteCloudSqlConfig(cloudSqlRuntime)
      ? buildPoolConfig({ ...cloudSqlRuntime!, max: 10 })
      : buildPoolConfig({ connectionString: databaseUrl!, max: 10 });

    appPool = new Pool(appPoolConfig);
    appPool.on('error', (error) => {
      console.error('Unexpected error on idle PostgreSQL application pool client:', error.message);
    });
  }
  return appPool;
}

export function getDb(): NodePgDatabase<typeof schema> {
  if (!appDb) {
    appDb = drizzle(getPgPool(), { schema });
  }
  return appDb;
}

export const pgPool: Pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const pool = getPgPool();
    const value = Reflect.get(pool, prop, pool);
    return typeof value === 'function' ? value.bind(pool) : value;
  },
});

export const db: NodePgDatabase<typeof schema> = new Proxy({} as NodePgDatabase<typeof schema>, {
  get(_target, prop) {
    const drizzleInstance = getDb();
    const value = Reflect.get(drizzleInstance, prop, drizzleInstance);
    return typeof value === 'function' ? value.bind(drizzleInstance) : value;
  },
});

interface AdminPoolInstance {
  id: number;
  pool: Pool;
  db: NodePgDatabase<typeof schema>;
  activeLeases: number;
  draining: boolean;
  drainPromise?: Promise<void>;
  drainResolve?: () => void;
}

let currentAdminInstance: AdminPoolInstance | undefined = undefined;
let nextAdminInstanceId = 1;
let activeShutdownPromise: Promise<void> | undefined = undefined;

function buildAdminPoolConfig(): PoolConfig {
  const cloudSqlRuntime = resolveCloudSqlRuntimeConfig();
  const databaseUrl = readTrimmedEnv('DATABASE_URL');
  const adminDatabaseUrl = readTrimmedEnv('ADMIN_DATABASE_URL');
  const isProduction = readTrimmedEnv('NODE_ENV') === 'production';

  if (cloudSqlRuntime) {
    const adminUser = readTrimmedEnv('SQL_ADMIN_USER');
    const adminPassword = readTrimmedEnv('SQL_ADMIN_PASSWORD');
    if (!adminUser || !adminPassword) {
      throw new Error(
        'Cloud SQL schema migrations require SQL_ADMIN_USER and SQL_ADMIN_PASSWORD.'
      );
    }

    if (isProduction && adminUser === cloudSqlRuntime.user) {
      throw new Error(
        'In production, SQL_ADMIN_USER must be separate from the runtime SQL_USER account.'
      );
    }

    return buildPoolConfig({
      host: cloudSqlRuntime.host,
      database: cloudSqlRuntime.database,
      user: adminUser,
      password: adminPassword,
      max: 2,
    });
  }

  let targetUrl = adminDatabaseUrl;
  if (!targetUrl) {
    if (isProduction) {
      throw new Error(
        'In production, migrations require separate admin credentials via ADMIN_DATABASE_URL or SQL_ADMIN_USER/SQL_ADMIN_PASSWORD.'
      );
    }
    targetUrl = databaseUrl;
  }

  if (!targetUrl) {
    throw new Error(
      'PostgreSQL admin pool requires Cloud SQL admin credentials, ADMIN_DATABASE_URL, or DATABASE_URL.'
    );
  }

  if (isProduction && databaseUrl && adminDatabaseUrl && databaseUrl === adminDatabaseUrl) {
    throw new Error(
      'In production, ADMIN_DATABASE_URL must be separate from the runtime DATABASE_URL.'
    );
  }

  return buildPoolConfig({
    connectionString: targetUrl,
    max: 2,
  });
}

/**
 * Lazily create and return a shared admin pool used for migrations and
 * advisory-lock protected operations. Reuses a singleton admin pool to avoid
 * connection churn, closed during application shutdown via closeAdminPostgresPools().
 */
export function ensureAdminPool(): { pool: Pool; db: NodePgDatabase<typeof schema> } {
  if (!currentAdminInstance || currentAdminInstance.draining) {
    const adminPoolConfig = buildAdminPoolConfig();
    const pool = new Pool(adminPoolConfig);
    pool.on('error', (error) => {
      console.error('Unexpected error on idle PostgreSQL admin pool client:', error.message);
    });
    const db = drizzle(pool, { schema });
    currentAdminInstance = {
      id: nextAdminInstanceId++,
      pool,
      db,
      activeLeases: 0,
      draining: false,
    };
  }

  return {
    pool: currentAdminInstance.pool,
    db: currentAdminInstance.db,
  };
}

export interface AdminPoolLease {
  pool: Pool;
  db: NodePgDatabase<typeof schema>;
  instanceId: number;
  release: () => Promise<void>;
}

/**
 * Acquire a tracked lease on the shared admin pool. Every operation that accesses
 * the admin pool must acquire a lease and release it in a finally block so that
 * shutdown can safely drain all active operations before closing the pool.
 */
export function acquireAdminPoolLease(): AdminPoolLease {
  ensureAdminPool();
  const instance = currentAdminInstance!;
  instance.activeLeases++;

  let released = false;
  return {
    pool: instance.pool,
    db: instance.db,
    instanceId: instance.id,
    release: async () => {
      if (released) return;
      released = true;
      instance.activeLeases = Math.max(0, instance.activeLeases - 1);
      if (instance.activeLeases === 0 && instance.drainResolve) {
        instance.drainResolve();
      }
    },
  };
}

export interface AdminPostgresClient {
  pool: Pool;
  db: NodePgDatabase<typeof schema>;
  close: () => Promise<void>;
}

export function createAdminPostgresClient(): AdminPostgresClient {
  const lease = acquireAdminPoolLease();
  const instance = currentAdminInstance!;
  let closed = false;
  return {
    pool: lease.pool,
    db: lease.db,
    close: async () => {
      if (closed) return;
      closed = true;
      await lease.release();
      if (instance.activeLeases === 0 && !instance.draining) {
        await closeAdminPostgresPools();
      }
    },
  };
}

export async function withAdminAdvisoryLock<T>(
  lockId: number,
  callback: (adminDb: NodePgDatabase<typeof schema>, lockClient: PoolClient) => Promise<T>
): Promise<T> {
  const lease = acquireAdminPoolLease();
  try {
    const lockClient = await lease.pool.connect();
    let lockAcquired = false;
    try {
      await lockClient.query('SELECT pg_advisory_lock($1)', [lockId]);
      lockAcquired = true;
      const sessionDb = drizzle(lockClient, { schema });
      return await callback(sessionDb, lockClient);
    } finally {
      try {
        if (lockAcquired) {
          await lockClient.query('ROLLBACK').catch(() => undefined);
          await lockClient.query('SELECT pg_advisory_unlock($1)', [lockId]).catch(() => undefined);
        }
      } finally {
        lockClient.release();
      }
    }
  } finally {
    await lease.release();
  }
}

export async function checkPostgresHealth(): Promise<boolean> {
  try {
    await getPgPool().query('SELECT 1');
    return true;
  } catch (error) {
    console.error(
      'PostgreSQL health check failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return false;
  }
}

export async function closeAdminPostgresPools(): Promise<void> {
  if (activeShutdownPromise) {
    await activeShutdownPromise;
    return;
  }

  const instance = currentAdminInstance;
  if (!instance) {
    return;
  }

  currentAdminInstance = undefined;
  instance.draining = true;

  activeShutdownPromise = (async () => {
    try {
      if (instance.activeLeases > 0) {
        if (!instance.drainPromise) {
          instance.drainPromise = new Promise<void>((resolve) => {
            instance.drainResolve = resolve;
          });
        }
        await instance.drainPromise;
      }
      await instance.pool.end();
    } finally {
      activeShutdownPromise = undefined;
    }
  })();

  await activeShutdownPromise;
}

export async function closePostgresPool(): Promise<void> {
  const poolToClose = appPool;
  appPool = undefined;
  appDb = undefined;
  const promises: Promise<void>[] = [];
  if (poolToClose) {
    promises.push(poolToClose.end());
  }
  promises.push(closeAdminPostgresPools());
  await Promise.all(promises);
}
