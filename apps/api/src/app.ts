import { createRequire } from 'node:module';
import { env } from './config/env';
import { getDatabaseDriver } from './db/driver';
import { createApp } from './app-factory';

const loadModule = createRequire(__filename);

const cloudSqlConfig = {
  host: env.SQL_HOST,
  database: env.SQL_DB_NAME,
  user: env.SQL_USER,
  password: env.SQL_PASSWORD,
};

if (getDatabaseDriver(env.DATABASE_URL, cloudSqlConfig) !== 'postgres') {
  throw new Error(
    'The API runtime requires PostgreSQL configuration via Cloud SQL (SQL_HOST, SQL_DB_NAME, SQL_USER, SQL_PASSWORD) or DATABASE_URL.'
  );
}

const routeModule = loadModule('./routes/postgres');

const app = createApp({
  apiRouter: routeModule.default,
  corsOrigin: env.CORS_ORIGIN,
  healthCheck: routeModule.databaseHealthCheck,
});

export default app;
