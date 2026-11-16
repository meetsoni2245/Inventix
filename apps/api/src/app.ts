import { createRequire } from 'node:module';
import { env } from './config/env';
import { getDatabaseDriver } from './db/driver';
import { createApp } from './app-factory';

const loadModule = createRequire(__filename);

if (getDatabaseDriver(env.DATABASE_URL) !== 'postgres') {
  throw new Error(
    'The API runtime requires a PostgreSQL DATABASE_URL. SQLite remains available only to legacy modules and tests.'
  );
}

const routeModule = loadModule('./routes/postgres');

const app = createApp({
  apiRouter: routeModule.default,
  corsOrigin: env.CORS_ORIGIN,
  healthCheck: routeModule.databaseHealthCheck,
});

export default app;
