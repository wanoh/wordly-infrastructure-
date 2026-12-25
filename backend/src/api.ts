import type { Server as HttpServer } from 'node:http';
import type { Express } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { createApp } from './app.ts';
import type { Config } from './config/env.ts';
import { RedisLockout, type Lockout } from './http/lockout.ts';
import { RedisRateLimiter, type RateLimiter } from './http/rate-limit.ts';
import type { Database } from './infra/db.ts';
import type { ReadinessCheck } from './modules/health/health.routes.ts';
import { LedgerService } from './modules/economy/ledger.service.ts';
import { RewardService } from './modules/economy/rewards.service.ts';
import { InventoryService } from './modules/inventory/inventory.service.ts';
import { inventoryRouter } from './modules/inventory/inventory.routes.ts';
import { GamesService } from './modules/games/games.service.ts';
import { gamesRouter } from './modules/games/games.routes.ts';
import { GameSessionService } from './modules/games/game-session.service.ts';
import { sessionsRouter } from './modules/games/sessions.routes.ts';
import type { WordSets } from './modules/games/word-sets.ts';
import { BullMqMatchTimers } from './jobs/match-timers.ts';
import {
  MatchService,
  type MatchOutbound,
  type MatchTimers,
} from './modules/matches/match.service.ts';
import { matchesRouter } from './modules/matches/matches.routes.ts';
import { RoomService, type RoomChange } from './modules/matches/room.service.ts';
import { MatchBroadcaster } from './modules/realtime/match-broadcaster.ts';
import { RedisPresence } from './modules/realtime/presence.ts';
import { RoomBroadcaster } from './modules/realtime/room-broadcaster.ts';
import { attachRealtime, type Realtime } from './modules/realtime/socket-server.ts';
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
  /** Defaults to BullMQ delayed jobs on REDIS_URL. */
  matchTimers?: MatchTimers;
}

export interface ApiServer {
  app: Express;
  /** Starts Socket.IO (`/play`) on the HTTP server; room changes then reach sockets. */
  attachRealtime(httpServer: HttpServer): Realtime;
  /** Broadcasts changes made outside a request (in-process jobs). */
  publishRoomChanges: (changes: readonly RoomChange[]) => void;
  /** For in-process timer processing (WORKER_IN_API). */
  matches: MatchService;
  /** For the in-process unequip job (WORKER_IN_API). */
  inventory: InventoryService;
  /** Closes the timer queue connection. */
  close(): Promise<void>;
}

/** HTTP app only (REST tests). */
export function createApiApp(deps: ApiDependencies): Express {
  return createApiServer(deps).app;
}

/** Composition root for the `api` process: wires services into HTTP and Socket.IO. */
export function createApiServer(deps: ApiDependencies): ApiServer {
  const { config, logger, db, redis, now } = deps;
  // Set once Socket.IO is attached; until then room changes have nobody to tell.
  let onRoomChange: (change: RoomChange) => void = () => undefined;
  let onMatchEvents: (events: MatchOutbound[]) => void = () => undefined;
  const presence = new RedisPresence(redis, config.PRESENCE_TTL_SECONDS);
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
    // The avatar is an equipped cosmetic (D-10): ownership and slot rules live in inventory.
    equipAvatar: (playerId, itemId, tx) => inventory.equip(playerId, 'avatar', itemId, tx),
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
  // Rewards credit gems through the ledger, inside the action's transaction (§9).
  const ledger = new LedgerService(db);
  const rewards = new RewardService({ ledger, logger });
  const inventory = new InventoryService({ db, ledger, entitlements, ...clock });
  const gameSessions = new GameSessionService({
    db,
    wordSets: deps.wordSets,
    dailyTimeZone: config.DAILY_TZ,
    entitlements,
    rewards,
    ...clock,
  });
  const roomService = new RoomService({
    db,
    entitlements,
    inviteSecret: config.SESSION_SECRET,
    capacity: config.ROOM_CAPACITY,
    idleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    onChange: (change) => {
      onRoomChange(change);
    },
    onLeaveDuringMatch: (tx, roomId, playerId) => matchService.forfeitOnLeave(tx, roomId, playerId),
    ...clock,
  });
  // A BullMQ producer unless a test passes timers; closed with the server.
  const timers: MatchTimers =
    deps.matchTimers ??
    new BullMqMatchTimers({ url: config.REDIS_URL, maxRetriesPerRequest: null });
  const matchService: MatchService = new MatchService({
    db,
    wordSets: deps.wordSets,
    sessions: gameSessions,
    dailyTimeZone: config.DAILY_TZ,
    rewards,
    rules: {
      durationSeconds: config.MATCH_DURATION_SECONDS,
      countdownSeconds: config.MATCH_COUNTDOWN_SECONDS,
      disconnectGraceSeconds: config.MATCH_DISCONNECT_GRACE_SECONDS,
    },
    roomIdleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    timers,
    isConnected: (roomId, playerId) => presence.isConnected(roomId, playerId),
    onEvents: (events) => {
      onMatchEvents(events);
    },
    onRoomChanges: (changes) => {
      roomService.publish(changes);
    },
    onTimerError: (err: unknown) => {
      logger.warn({ err }, 'match timer not armed; the sweep will apply it');
    },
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

  const app = createApp({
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
      matchesRouter({ sessions, service: matchService }),
      inventoryRouter({ db, sessions, service: inventory }),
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

  const validate = config.DEPLOY_ENV !== 'production';
  return {
    app,
    publishRoomChanges: (changes) => {
      roomService.publish(changes);
    },
    matches: matchService,
    inventory,
    close: async () => {
      if (timers instanceof BullMqMatchTimers) await timers.close();
    },
    attachRealtime: (httpServer) => {
      const realtime = attachRealtime(httpServer, config.REDIS_URL, {
        db,
        logger,
        sessions,
        rooms: roomService,
        matches: matchService,
        presence,
        limiter,
        allowedOrigins: config.ALLOWED_ORIGINS,
        limits: {
          eventsPerWindow: config.SOCKET_EVENTS_PER_WINDOW,
          windowSeconds: config.SOCKET_RATE_WINDOW_SECONDS,
          reauthSeconds: config.SOCKET_REAUTH_SECONDS,
          presenceTtlSeconds: config.PRESENCE_TTL_SECONDS,
          guessesPerWindow: config.MATCH_GUESSES_PER_WINDOW,
          guessWindowSeconds: config.MATCH_GUESS_WINDOW_SECONDS,
        },
        validate,
      });
      const broadcaster = new RoomBroadcaster({
        nsp: realtime.nsp,
        rooms: roomService,
        presence,
        logger,
        validate,
      });
      onRoomChange = broadcaster.onChange;
      onMatchEvents = new MatchBroadcaster({ nsp: realtime.nsp, validate, logger }).publish;
      return realtime;
    },
  };
}
