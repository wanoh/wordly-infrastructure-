import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type Router } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import type { Config } from './config/env.ts';
import { loadSession, originCheck } from './http/auth.ts';
import { errorHandler, notFoundHandler } from './http/errors.ts';
import { buildOpenApiDocument } from './http/openapi.ts';
import { requestContext } from './http/request-context.ts';
import { healthRouter, type ReadinessCheck } from './modules/health/health.routes.ts';
import { authRouter } from './modules/identity/auth.routes.ts';
import type { SessionAuthenticator } from './modules/identity/session.service.ts';

export interface AppDependencies {
  config: Pick<
    Config,
    'DEPLOY_ENV' | 'ALLOWED_ORIGINS' | 'APP_VERSION' | 'COOKIE_DOMAIN' | 'TRUST_PROXY'
  >;
  logger: Logger;
  /** Fatal readiness probes, e.g. `{ database, redis }`. */
  readiness: Readonly<Record<string, ReadinessCheck>>;
  sessions: SessionAuthenticator;
  /** Feature routers mounted under `/v1` (composed in api.ts). */
  v1Routers?: readonly Router[];
}

export function createApp({
  config,
  logger,
  readiness,
  sessions,
  v1Routers = [],
}: AppDependencies): Express {
  const app = express();
  // Contract checks stay on everywhere except production (staging included).
  const production = config.DEPLOY_ENV === 'production';
  app.set('validateResponses', !production);
  app.set('query parser', 'simple');
  app.set('trust proxy', config.TRUST_PROXY);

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

  app.use(healthRouter(readiness, config.APP_VERSION));

  const cookies = { domain: config.COOKIE_DOMAIN };
  const v1 = express.Router();
  v1.use(originCheck(config.ALLOWED_ORIGINS));
  v1.use(loadSession(sessions, cookies));
  if (!production) {
    const document = buildOpenApiDocument();
    v1.get('/openapi.json', (_req, res) => {
      res.json(document);
    });
  }
  v1.use(authRouter(sessions, cookies));
  for (const router of v1Routers) v1.use(router);
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler({ validateResponses: !production }));
  return app;
}
