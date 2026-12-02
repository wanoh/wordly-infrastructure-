import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import type { Config } from './config/env.ts';
import { errorHandler, notFoundHandler } from './http/errors.ts';
import { buildOpenApiDocument } from './http/openapi.ts';
import { requestContext } from './http/request-context.ts';
import { healthRouter, type ReadinessCheck } from './modules/health/health.routes.ts';

export interface AppDependencies {
  config: Pick<Config, 'NODE_ENV' | 'ALLOWED_ORIGINS'>;
  logger: Logger;
  /** Fatal readiness probes, e.g. `{ database, redis }`. */
  readiness: Readonly<Record<string, ReadinessCheck>>;
}

export function createApp({ config, logger, readiness }: AppDependencies): Express {
  const app = express();
  const production = config.NODE_ENV === 'production';
  app.set('validateResponses', !production);
  app.set('query parser', 'simple');

  app.use(requestContext(logger));
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        callback(null, origin !== undefined && config.ALLOWED_ORIGINS.includes(origin));
      },
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'X-Request-Id'],
      exposedHeaders: ['X-Request-Id'],
      maxAge: 600,
    }),
  );
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '32kb' }));

  app.use(healthRouter(readiness));

  const v1 = express.Router();
  if (!production) {
    const document = buildOpenApiDocument();
    v1.get('/openapi.json', (_req, res) => {
      res.json(document);
    });
  }
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler({ validateResponses: !production }));
  return app;
}
