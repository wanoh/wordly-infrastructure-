import type { Express } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { createApp } from './app.ts';
import type { Config } from './config/env.ts';
import { RedisRateLimiter, type RateLimiter } from './http/rate-limit.ts';
import type { Database } from './infra/db.ts';
import type { ReadinessCheck } from './modules/health/health.routes.ts';
import { MiniPayAuthService, type ProofVerifier } from './modules/identity/minipay-auth.service.ts';
import { miniPayRouter } from './modules/identity/minipay.routes.ts';
import { SessionService } from './modules/identity/session.service.ts';

export interface ApiDependencies {
  config: Config;
  logger: Logger;
  db: Database;
  redis: Redis;
  readiness: Readonly<Record<string, ReadinessCheck>>;
  /** Test seams. */
  now?: () => Date;
  proofVerifier?: ProofVerifier;
  rateLimiter?: RateLimiter;
}

/** Composition root for the `api` process: wires services into the HTTP app. */
export function createApiApp(deps: ApiDependencies): Express {
  const { config, logger, db, redis, now } = deps;
  const sessions = new SessionService({
    db,
    secret: config.SESSION_SECRET,
    ttlSeconds: config.SESSION_TTL_SECONDS,
    touchSeconds: config.SESSION_TOUCH_SECONDS,
    ...(now && { now }),
  });
  const minipay = new MiniPayAuthService({
    db,
    sessions,
    chainId: config.CHAIN_ID,
    devicePepper: config.DEVICE_CRED_PEPPER,
    walletProofAddress: config.WALLET_PROOF_ADDRESS,
    challengeTtlSeconds: config.PROOF_CHALLENGE_TTL_SECONDS,
    ...(deps.proofVerifier && { proofVerifier: deps.proofVerifier }),
    ...(now && { now }),
  });
  const limiter =
    deps.rateLimiter ??
    new RedisRateLimiter(redis, config.SESSION_SECRET, (err: unknown) => {
      logger.warn({ err }, 'rate limiter unavailable; allowing request');
    });

  return createApp({
    config,
    logger,
    readiness: deps.readiness,
    sessions,
    v1Routers: [
      miniPayRouter({
        service: minipay,
        limiter,
        cookies: { domain: config.COOKIE_DOMAIN },
        deviceCookieMaxAgeDays: config.DEVICE_COOKIE_MAX_AGE_DAYS,
        limits: {
          perIp: config.AUTH_RATE_LIMIT_PER_IP,
          perAddress: config.AUTH_RATE_LIMIT_PER_ADDRESS,
        },
      }),
    ],
  });
}
