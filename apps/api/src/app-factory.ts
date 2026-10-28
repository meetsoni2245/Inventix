import express, { type Router } from 'express';
import cors from 'cors';
import { errorHandler } from './middleware/error-handler';
import { notFoundHandler } from './middleware/not-found';

export interface AppDependencies {
  apiRouter: Router;
  corsOrigin: string;
}

export function createApp(dependencies: AppDependencies) {
  const app = express();

  app.use(
    cors({
      origin: dependencies.corsOrigin,
      credentials: false,
    })
  );
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'inventix-api' });
  });

  app.use('/api', dependencies.apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
