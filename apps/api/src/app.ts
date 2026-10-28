import { env } from './config/env';
import routes from './routes';
import { createApp } from './app-factory';

const app = createApp({
  apiRouter: routes,
  corsOrigin: env.CORS_ORIGIN,
});

export default app;
