import express, { type Router } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { errorHandler } from './middleware/error-handler';
import { notFoundHandler } from './middleware/not-found';

export interface AppDependencies {
  apiRouter: Router;
  corsOrigin: string;
  healthCheck?: () => Promise<boolean>;
}

export function createApp(dependencies: AppDependencies) {
  const app = express();

  // Trust the first proxy (nginx) for correct client IP resolution
  // Required when deployed behind a reverse proxy that sets X-Forwarded-For
  app.set('trust proxy', 1);

  app.use(
    cors({
      origin: dependencies.corsOrigin,
      credentials: false,
    })
  );

  // Security headers. CSP and HSTS are intentionally left unconfigured so they
  // do not break the frontend or non-HTTPS deployments; they can be enabled
  // per-environment when deployment requirements are known.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      originAgentCluster: false,
      referrerPolicy: { policy: 'no-referrer' },
      xContentTypeOptions: true,
      xFrameOptions: { action: 'deny' },
      xXssProtection: false,
      hsts: false,
      hidePoweredBy: true,
    })
  );

  // Public API request bodies contain small validated command payloads. Keep an
  // explicit ingress cap so oversized JSON is rejected before JSON parsing.
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', async (_req, res) => {
    try {
      if (dependencies.healthCheck && !(await dependencies.healthCheck())) {
        res.status(503).json({ status: 'unavailable', service: 'inventix-api' });
        return;
      }
      res.json({ status: 'ok', service: 'inventix-api' });
    } catch (error) {
      console.error(
        'Health check error:',
        error instanceof Error ? error.message : 'unknown error'
      );
      res.status(503).json({ status: 'unavailable', service: 'inventix-api' });
    }
  });

  app.use('/api', dependencies.apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
