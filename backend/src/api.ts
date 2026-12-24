import type { Express } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { createApp } from './app.ts';
import type { Config } from './config/env.ts';
import { RedisLockout, type Lockout } from './http/lockout.ts';
import { RedisRateLimiter, type RateLimiter } from './http/rate-limit.ts';
import type { Database } from './infra/db.ts';
import type { ReadinessCheck } from './modules/health/health.routes.ts';
import { GamesService } from './modules/games/games.service.ts';
import { gamesRouter } from './modules/games/games.routes.ts';
import { GameSessionService } from './modules/games/game-session.service.ts';
import { sessionsRouter } from './modules/games/sessions.routes.ts';
import type { WordSets } from './modules/games/word-sets.ts';
import { RoomService } from './modules/matches/room.service.ts';
import { roomsRouter } from './modules/matches/rooms.routes.ts';
import { MiniPayAuthService } from './modules/identity/minipay-auth.service.ts';
import { createChainReader, type ChainReader } from './infra/chain.ts';
import { miniPayRouter } from './modules/identity/minipay.routes.ts';
import { SessionService } from './modules/identity/session.service.ts';
import { ConsentService } from './modules/profiles/consent.service.ts';
import { ProfileService } from './modules/profiles/profile.service.ts';
import { profilesRouter } from './modules/profiles/profiles.routes.ts';
import { ReportService } from './modules/profiles/report.service.ts';
import { EntitlementsService } from './modules/subscriptions/entitlements.service.ts';
import { entitlementsRouter } from './modules/subscriptions/entitlements.routes.ts';

export interface ApiDependencies {
  config: Config;
  logger: Logger;
  db: Database;
  redis: Redis;
  readiness: Readonly<Record<string, ReadinessCheck>>;
  /** Loaded by the caller (server boot) and kept fresh via the words-published channel. */
  wordSets: WordSets;
  /** Test seams. */
  now?: () => Date;
  /** Defaults to a viem reader over CHAIN_RPC_URL when configured. */
  chain?: ChainReader;
  rateLimiter?: RateLimiter;
  lockout?: Lockout;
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
    chain:
      deps.chain ??
      (config.CHAIN_RPC_URL === undefined
        ? undefined
        : createChainReader({ chainId: config.CHAIN_ID, rpcUrl: config.CHAIN_RPC_URL })),
    proofConfirmations: config.PROOF_CONFIRMATIONS,
    proofGraceSeconds: config.PROOF_CONFIRM_GRACE_SECONDS,
    // Never log the RPC URL itself: hosted RPC URLs often embed an API key.
    onChainError: (err: unknown) => {
      logger.warn({ errName: err instanceof Error ? err.name : 'unknown' }, 'chain read failed');
    },
    ...(now && { now }),
  });
  const limiter =
    deps.rateLimiter ??
    new RedisRateLimiter(redis, config.SESSION_SECRET, (err: unknown) => {
      logger.warn({ err }, 'rate limiter unavailable; allowing request');
    });

  const clock = now ? { now } : {};
  const profiles = new ProfileService({
    db,
    supportedLanguages: config.SUPPORTED_LANGUAGES,
    requiredConsents: { terms: config.TERMS_VERSION, privacy: config.PRIVACY_VERSION },
    ...clock,
  });
  const consents = new ConsentService({
    db,
    current: {
      terms: config.TERMS_VERSION,
      privacy: config.PRIVACY_VERSION,
      analytics: config.ANALYTICS_CONSENT_VERSION,
    },
    ...clock,
  });
  const reports = new ReportService({ db });
  const entitlements = new EntitlementsService({
    db,
    redis,
    dailyTimeZone: config.DAILY_TZ,
    onCacheError: (err: unknown) => {
      logger.warn({ err }, 'entitlements cache unavailable; reading the database');
    },
    ...clock,
  });
  const gameSessions = new GameSessionService({
    db,
    wordSets: deps.wordSets,
    dailyTimeZone: config.DAILY_TZ,
    entitlements,
    ...clock,
  });
  const roomService = new RoomService({
    db,
    entitlements,
    inviteSecret: config.SESSION_SECRET,
    capacity: config.ROOM_CAPACITY,
    idleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    ...clock,
  });
  const lockout =
    deps.lockout ??
    new RedisLockout(
      redis,
      config.SESSION_SECRET,
      {
        maxFailures: config.ROOM_JOIN_LOCKOUT_FAILURES,
        lockSeconds: config.ROOM_JOIN_LOCKOUT_SECONDS,
      },
      (err: unknown) => {
        logger.warn({ err }, 'join lockout unavailable; allowing request');
      },
    );
  const gamesService = new GamesService({
    db,
    dailyTimeZone: config.DAILY_TZ,
    playedLookup: gameSessions.hasFinishedDaily,
    ...clock,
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
      gamesRouter(gamesService),
      entitlementsRouter({ sessions, entitlements }),
      sessionsRouter({
        db,
        sessions,
        service: gameSessions,
        limiter,
        limits: { guessesPerMinute: config.GUESSES_PER_MINUTE },
      }),
      roomsRouter({
        db,
        sessions,
        service: roomService,
        limiter,
        lockout,
        limits: { joinsPerMinute: config.ROOM_JOINS_PER_MINUTE },
      }),
      profilesRouter({
        sessions,
        profiles,
        consents,
        reports,
        limiter,
        limits: {
          profileUpdatesPerMinute: config.PROFILE_UPDATES_PER_MINUTE,
          reportsPerHour: config.REPORTS_PER_HOUR,
        },
      }),
    ],
  });
}
