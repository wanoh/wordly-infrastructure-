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
import { achievementRouter } from './modules/achievements/achievement.routes.ts';
import { AchievementService } from './modules/achievements/achievement.service.ts';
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
import { RefundService } from './modules/payments/refund.service.ts';
import { MatchHistoryService } from './modules/matches/match-history.ts';
import { matchesRouter } from './modules/matches/matches.routes.ts';
import { RoomService, type RoomChange } from './modules/matches/room.service.ts';
import { MatchBroadcaster } from './modules/realtime/match-broadcaster.ts';
import { RedisPresence } from './modules/realtime/presence.ts';
import { RoomBroadcaster } from './modules/realtime/room-broadcaster.ts';
import { attachRealtime, type Realtime } from './modules/realtime/socket-server.ts';
import { roomsRouter } from './modules/matches/rooms.routes.ts';
import { MiniPayAuthService } from './modules/identity/minipay-auth.service.ts';
import {
  createChainReader,
  type PaymentChainReader,
  type ReceiptReader,
  type TokenReader,
  type TreasuryReader,
} from './infra/chain.ts';
import { PaymentVerifier } from './modules/payments/payment-verifier.ts';
import { BullMqPaymentVerifications } from './jobs/payment-verifications.ts';
import { PaymentTokens, treasuryRequirement } from './modules/payments/payment-tokens.ts';
import { PurchaseService, type PaymentVerifications } from './modules/payments/purchase.service.ts';
import { purchaseRouter } from './modules/payments/purchase.routes.ts';
import { miniPayRouter } from './modules/identity/minipay.routes.ts';
import { SessionService } from './modules/identity/session.service.ts';
import { ConsentService } from './modules/profiles/consent.service.ts';
import { ProfileService } from './modules/profiles/profile.service.ts';
import { profilesRouter } from './modules/profiles/profiles.routes.ts';
import { ReportService } from './modules/profiles/report.service.ts';
import { EntitlementsService } from './modules/subscriptions/entitlements.service.ts';
import { SubscriptionService } from './modules/subscriptions/subscription.service.ts';
import { subscriptionRouter } from './modules/subscriptions/subscription.routes.ts';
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
  chain?: ReceiptReader;
  /** Token metadata for the payment assertion; defaults to the same viem reader. */
  tokenReader?: TokenReader;
  /** Treasury Safe check (TREASURY_CHECK=safe); defaults to the viem reader. */
  treasuryReader?: TreasuryReader;
  /** Receipts, logs and block times for payment verification; defaults to the viem reader. */
  paymentChain?: PaymentChainReader;
  /** Defaults to a BullMQ producer on REDIS_URL. */
  paymentVerifications?: PaymentVerifications;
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
  /** For the in-process pass lifecycle job (WORKER_IN_API). */
  subscriptions: SubscriptionService;
  entitlements: EntitlementsService;
  /** Accepted tokens; boot asserts them against the chain (`verify()`). */
  paymentTokens: PaymentTokens;
  /** For the in-process payment jobs (WORKER_IN_API); undefined while payments are off. */
  paymentVerifier: PaymentVerifier | undefined;
  /** Closes the timer and payment queue connections. */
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
  // One viem client serves wallet proofs and the payment token assertion.
  const viemReader =
    config.CHAIN_RPC_URL === undefined
      ? undefined
      : createChainReader({
          chainId: config.CHAIN_ID,
          rpcUrl: config.CHAIN_RPC_URL,
          fallbackRpcUrl: config.CHAIN_RPC_URL_FALLBACK,
        });
  const minipay = new MiniPayAuthService({
    db,
    sessions,
    chainId: config.CHAIN_ID,
    devicePepper: config.DEVICE_CRED_PEPPER,
    walletProofAddress: config.WALLET_PROOF_ADDRESS,
    challengeTtlSeconds: config.PROOF_CHALLENGE_TTL_SECONDS,
    chain: deps.chain ?? viemReader,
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
  const achievements = new AchievementService({
    db,
    playerRefSecret: config.PLAYER_REF_SECRET,
    chainId: config.CHAIN_ID,
    minAccountAgeDays: config.ATTESTATION_MIN_ACCOUNT_AGE_DAYS,
    ...clock,
  });
  const gameSessions = new GameSessionService({
    db,
    wordSets: deps.wordSets,
    dailyTimeZone: config.DAILY_TZ,
    entitlements,
    rewards,
    achievements,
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
    achievements,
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
  // Payments run only with a treasury and a chain reader (General PRD §11.1).
  const paymentTokens = new PaymentTokens({
    tokens: config.PAYMENT_TOKENS_JSON[String(config.CHAIN_ID)] ?? [],
    reader: config.TREASURY_ADDRESS === undefined ? undefined : (deps.tokenReader ?? viemReader),
    treasury: treasuryRequirement(config, deps.treasuryReader ?? viemReader),
  });
  // No queue while payments are off: no order can be submitted without a treasury.
  const paymentVerifications: PaymentVerifications | undefined =
    deps.paymentVerifications ??
    (config.TREASURY_ADDRESS === undefined
      ? undefined
      : new BullMqPaymentVerifications({ url: config.REDIS_URL, maxRetriesPerRequest: null }));
  const purchases = new PurchaseService({
    db,
    chainId: config.CHAIN_ID,
    tokens: paymentTokens,
    treasury: config.TREASURY_ADDRESS,
    confirmations: config.PAYMENT_CONFIRMATIONS,
    orderTtlSeconds: config.PAYMENT_ORDER_TTL_SECONDS,
    addCashDeeplink: config.MINIPAY_ADD_CASH_DEEPLINK,
    verifications: paymentVerifications ?? { enqueue: () => Promise.resolve() },
    onEnqueueError: (err: unknown) => {
      logger.warn({ err }, 'payment verification not queued; the sweep will pick it up');
    },
    ...clock,
  });
  const subscriptions = new SubscriptionService({
    db,
    reminderDays: config.SUBSCRIPTION_REMINDER_DAYS,
    graceDays: config.SUBSCRIPTION_GRACE_DAYS,
    maxQueuedPeriods: config.SUBSCRIPTION_MAX_QUEUED_PERIODS,
    ...clock,
  });
  const paymentChain = deps.paymentChain ?? viemReader;
  const paymentVerifier =
    config.TREASURY_ADDRESS === undefined || paymentChain === undefined
      ? undefined
      : createPaymentVerifier({
          config,
          db,
          ledger,
          logger,
          chain: paymentChain,
          tokens: paymentTokens,
          treasury: config.TREASURY_ADDRESS,
          onSubscriptionChanged: (playerId) => entitlements.invalidate(playerId),
          ...clock,
        });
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
      matchesRouter({
        sessions,
        service: matchService,
        history: new MatchHistoryService({ db, entitlements, ...clock }),
      }),
      inventoryRouter({ db, sessions, service: inventory }),
      achievementRouter({ sessions, service: achievements }),
      purchaseRouter({
        db,
        sessions,
        service: purchases,
        limiter,
        limits: { purchasesPerMinute: config.PURCHASES_PER_MINUTE },
      }),
      subscriptionRouter({
        db,
        sessions,
        subscriptions,
        purchases,
        refunds: new RefundService({ db, ledger, ...clock }),
        limiter,
        limits: { purchasesPerMinute: config.PURCHASES_PER_MINUTE },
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

  const validate = config.DEPLOY_ENV !== 'production';
  return {
    app,
    publishRoomChanges: (changes) => {
      roomService.publish(changes);
    },
    matches: matchService,
    inventory,
    subscriptions,
    entitlements,
    paymentTokens,
    paymentVerifier,
    close: async () => {
      if (timers instanceof BullMqMatchTimers) await timers.close();
      if (paymentVerifications instanceof BullMqPaymentVerifications) {
        await paymentVerifications.close();
      }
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

/** The verifier with its rules from config (shared by the API and the worker process). */
export function createPaymentVerifier(input: {
  config: Config;
  db: Database;
  ledger: LedgerService;
  logger: Logger;
  chain: PaymentChainReader;
  tokens: PaymentTokens;
  treasury: `0x${string}`;
  /** Drops a player's cached entitlements once a pass is applied. */
  onSubscriptionChanged?: (playerId: string) => Promise<void>;
  now?: () => Date;
}): PaymentVerifier {
  const { config } = input;
  return new PaymentVerifier({
    subscriptions: new SubscriptionService({
      db: input.db,
      graceDays: config.SUBSCRIPTION_GRACE_DAYS,
      maxQueuedPeriods: config.SUBSCRIPTION_MAX_QUEUED_PERIODS,
      ...(input.now && { now: input.now }),
    }),
    ...(input.onSubscriptionChanged && { onSubscriptionChanged: input.onSubscriptionChanged }),
    db: input.db,
    ledger: input.ledger,
    chain: input.chain,
    chainId: config.CHAIN_ID,
    tokens: input.tokens,
    treasury: input.treasury,
    logger: input.logger,
    rules: {
      confirmations: config.PAYMENT_CONFIRMATIONS,
      receiptTimeoutSeconds: config.PAYMENT_RECEIPT_TIMEOUT_SECONDS,
      lateGraceSeconds: config.PAYMENT_LATE_GRACE_SECONDS,
      reconcileMaxBlocks: config.PAYMENT_RECONCILE_MAX_BLOCKS,
      reconcileLookbackBlocks: config.PAYMENT_RECONCILE_LOOKBACK_BLOCKS,
      matchWindowSeconds: config.PAYMENT_MATCH_WINDOW_SECONDS,
    },
    ...(input.now && { now: input.now }),
  });
}
