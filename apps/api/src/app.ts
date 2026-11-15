import { createRequire } from 'node:module';
import { env } from './config/env';
import { getDatabaseDriver } from './db/driver';
import { createApp } from './app-factory';

const loadModule = createRequire(__filename);

const routeModule =
  getDatabaseDriver(env.DATABASE_URL) === 'postgres'
    ? loadModule('./routes/postgres')
    : loadModule('./routes');

const app = createApp({
  apiRouter: routeModule.default,
  corsOrigin: env.CORS_ORIGIN,
  healthCheck: routeModule.databaseHealthCheck,
});

export default app;
