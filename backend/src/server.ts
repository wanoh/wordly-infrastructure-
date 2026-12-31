import { createServer } from 'node:http';
import { createApiServer, createPaymentVerifier } from './api.ts';
import { ConfigError, loadConfig, type Config } from './config/env.ts';
import { createDatabase } from './infra/db.ts';
import { createLogger } from './infra/logger.ts';
import { createRedis } from './infra/redis.ts';
import type { Database } from './infra/db.ts';
import { BullMqMatchTimers, startMatchWorker } from './jobs/match-timers.ts';
import { startMaintenance } from './jobs/maintenance.ts';
import { LedgerService } from './modules/economy/ledger.service.ts';
import { RewardService } from './modules/economy/rewards.service.ts';
import { InventoryService } from './modules/inventory/inventory.service.ts';
import { PaymentTokens, treasuryRequirement } from './modules/payments/payment-tokens.ts';
import type { PaymentVerifier } from './modules/payments/payment-verifier.ts';
import { createChainReader } from './infra/chain.ts';
import { ChainIndexer, runIndexer } from './modules/blockchain/indexer.ts';
import { indexerStreams } from './modules/blockchain/streams.ts';
import { createRelayer } from './modules/blockchain/relayer-factory.ts';
import { AchievementService } from './modules/achievements/achievement.service.ts';
import { AttestationProcessor } from './modules/achievements/attestation.service.ts';
import { startPaymentWorker } from './jobs/payment-verifications.ts';
import { EntitlementsService } from './modules/subscriptions/entitlements.service.ts';
import { runSubscriptionLifecycle } from './modules/subscriptions/lifecycle.ts';
import { SubscriptionService } from './modules/subscriptions/subscription.service.ts';
import { MatchService } from './modules/matches/match.service.ts';
import { RoomService, type RoomChange } from './modules/matches/room.service.ts';
import { MatchBroadcaster } from './modules/realtime/match-broadcaster.ts';
import { RedisPresence } from './modules/realtime/presence.ts';
import { RoomBroadcaster } from './modules/realtime/room-broadcaster.ts';
import { createEmitterOnly } from './modules/realtime/socket-server.ts';
import { WORDS_PUBLISHED_CHANNEL, WordSets } from './modules/games/word-sets.ts';
import type { Logger } from 'pino';

async function startApi(config: Config, logger: Logger): Promise<void> {
  const { pool, db } = createDatabase(config.DATABASE_URL);
  const redis = createRedis(config.REDIS_URL);
  redis.on('error', (err: unknown) => {
    logger.warn({ err }, 'redis error');
  });
  await redis.connect().catch((err: unknown) => {
    // Readiness reports it; the process still starts so liveness works.
    logger.error({ err }, 'redis connection failed at boot');
  });

  // In-memory word sets (Backend PRD §7): loaded at boot, reloaded when a list is published.
  const wordSets = new WordSets(db);
  const loadWords = async (reason: string) => {
    try {
      const sets = await wordSets.load();
      logger.info({ reason, sets }, 'word sets loaded');
      if (sets.every((s) => s.answers === 0)) logger.warn('no published answer lists');
    } catch (err) {
      logger.error({ err, reason }, 'word sets failed to load');
    }
  };
  await loadWords('boot');
  const subscriber = redis.duplicate();
  subscriber.on('error', (err: unknown) => {
    logger.warn({ err }, 'redis subscriber error');
  });
  subscriber.on('message', (channel: string) => {
    if (channel === WORDS_PUBLISHED_CHANNEL) void loadWords('published');
  });
  await subscriber
    .connect()
    .then(() => subscriber.subscribe(WORDS_PUBLISHED_CHANNEL))
    .catch((err: unknown) => {
      logger.error({ err }, 'word reload subscription failed');
    });

  const api = createApiServer({
    config,
    logger,
    db,
    redis,
    wordSets,
    readiness: {
      database: () => pool.query('select 1'),
      redis: () => redis.ping(),
    },
  });

  await verifyPaymentTokens(api.paymentTokens, logger);

  const server = createServer(api.app);
  const realtime = api.attachRealtime(server);
  server.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'api listening');
  });

  // Not awaited: BullMQ waits for Redis indefinitely, and the API must start without it.
  const inProcessWorker = config.WORKER_IN_API
    ? startJobs(config, logger, db, {
        publishRoomChanges: api.publishRoomChanges,
        matches: api.matches,
        inventory: api.inventory,
        subscriptions: api.subscriptions,
        entitlements: api.entitlements,
        payments: api.paymentVerifier,
      }).catch((err: unknown) => {
        logger.error({ err }, 'in-process jobs failed to start');
        return undefined;
      })
    : undefined;

  const inProcessIndexer = config.INDEXER_IN_API
    ? startChainIndexer(config, db, logger)
    : undefined;

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    // Socket.IO's close also closes the HTTP server.
    void realtime.close().then(() => {
      void Promise.allSettled([
        inProcessWorker?.then((jobs) => jobs?.close()),
        inProcessIndexer?.stop(),
      ])
        .then(() => api.close())
        .then(() => Promise.allSettled([pool.end(), redis.quit(), subscriber.quit()]))
        .then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

/**
 * Boot-time token assertion (CLAUDE.md rule 6). A config that disagrees with the contracts
 * stops the process; an unreachable RPC only leaves payments unavailable (acceptance 10),
 * and the next payment request retries.
 */
async function verifyPaymentTokens(tokens: PaymentTokens, logger: Logger): Promise<void> {
  try {
    const state = await tokens.verify();
    if (state === 'mismatch') {
      logger.fatal(
        { mismatches: tokens.mismatches },
        'payment config (tokens or treasury) does not match the chain',
      );
      process.exit(1);
    }
    // Owner and threshold counts only, never owner addresses (rule 11).
    logger.info(
      { state, tokens: tokens.all.map((t) => t.symbol), treasury: tokens.treasury ?? 'unchecked' },
      'payment tokens',
    );
  } catch (err) {
    // Never log the RPC URL: hosted RPC URLs often embed an API key.
    logger.warn(
      { errName: err instanceof Error ? err.name : 'unknown' },
      'payment tokens not verified (chain unreachable); payments unavailable until it answers',
    );
  }
}

interface Jobs {
  close(): Promise<void>;
}

/** BullMQ schedulers and processors (Backend PRD §1): housekeeping and match timers. */
async function startJobs(
  config: Config,
  logger: Logger,
  db: Database,
  deps: {
    publishRoomChanges: (changes: readonly RoomChange[]) => void;
    matches: MatchService;
    inventory: Pick<InventoryService, 'unequipLapsed'>;
    subscriptions: Pick<SubscriptionService, 'runLifecycle'>;
    entitlements: Pick<EntitlementsService, 'invalidate'>;
    /** Undefined while payments are off. */
    payments?: Pick<PaymentVerifier, 'verify' | 'reconcile'> | undefined;
  },
): Promise<Jobs> {
  // BullMQ blocks on Redis and must retry forever, unlike the API's fail-fast client.
  const connection = { url: config.REDIS_URL, maxRetriesPerRequest: null };
  const payments = deps.payments;
  const relayer = await createRelayer(config, db, logger).catch((err: unknown) => {
    // Never log the error itself: it could carry KMS or RPC details.
    logger.error(
      { errName: err instanceof Error ? err.name : 'unknown' },
      'relayer unavailable (signer failed to start)',
    );
    return undefined;
  });
  // Settles, queues and sends attestations (Backend PRD §12); sends only with a relayer.
  const attestations = new AttestationProcessor({
    db,
    achievements: achievementServiceOf(config, db),
    sender: relayer?.attestations,
    chainId: config.CHAIN_ID,
    maxAttempts: config.ATTESTATION_MAX_ATTEMPTS,
  });
  const maintenance = await startMaintenance({
    connection,
    db,
    logger,
    roomSweepEveryMs: config.ROOM_EXPIRY_SWEEP_SECONDS * 1000,
    publishRoomChanges: deps.publishRoomChanges,
    sweepMatches: () => deps.matches.sweep(),
    matchSweepEveryMs: config.MATCH_SWEEP_SECONDS * 1000,
    ledgerInvariantPattern: config.LEDGER_INVARIANT_CRON,
    unequipLapsed: () => deps.inventory.unequipLapsed(),
    unequipEveryMs: config.COSMETICS_UNEQUIP_SWEEP_SECONDS * 1000,
    runSubscriptionLifecycle: () =>
      runSubscriptionLifecycle({
        subscriptions: deps.subscriptions,
        invalidate: (playerId) => deps.entitlements.invalidate(playerId),
        unequipLapsed: () => deps.inventory.unequipLapsed(),
        onError: (err) => {
          logger.warn({ err }, 'entitlements cache not dropped after a pass change');
        },
      }),
    subscriptionLifecycleEveryMs: config.SUBSCRIPTION_LIFECYCLE_SWEEP_SECONDS * 1000,
    processAttestations: async () => ({ ...(await attestations.process()) }),
    attestationEveryMs: config.ATTESTATION_PROCESS_SECONDS * 1000,
    ...(relayer && {
      monitorRelayer: async () => {
        const r = await relayer.relayer.monitor();
        return { ...r, balanceWei: String(r.balanceWei) };
      },
      relayerMonitorEveryMs: config.RELAYER_MONITOR_SECONDS * 1000,
    }),
    ...(payments && {
      reconcilePayments: async () => ({ ...(await payments.reconcile()) }),
      reconcileEveryMs: config.PAYMENT_RECONCILE_SECONDS * 1000,
    }),
  });
  const matchWorker = startMatchWorker({ connection, matches: deps.matches, logger });
  const paymentWorker =
    payments === undefined
      ? undefined
      : startPaymentWorker({ connection, verify: (id) => payments.verify(id), logger });
  logger.info({ inApi: config.PROCESS_TYPE === 'api' }, 'jobs started');
  return {
    close: async () => {
      await Promise.allSettled([maintenance.close(), matchWorker.close(), paymentWorker?.close()]);
    },
  };
}

/** `worker` process. */
async function startWorker(config: Config, logger: Logger): Promise<void> {
  const { pool, db } = createDatabase(config.DATABASE_URL);
  // Send-only Socket.IO: expired rooms reach their sockets on the API nodes via Redis.
  const emitter = createEmitterOnly(config.REDIS_URL, logger);
  const presenceRedis = createRedis(config.REDIS_URL);
  presenceRedis.on('error', (err: unknown) => {
    logger.warn({ err }, 'redis error');
  });
  await presenceRedis.connect().catch((err: unknown) => {
    logger.error({ err }, 'redis connection failed at boot');
  });
  const presence = new RedisPresence(presenceRedis, config.PRESENCE_TTL_SECONDS);
  const rooms = new RoomService({
    db,
    // The worker never creates rooms; it only reads them for broadcasts.
    entitlements: {
      feature: () => Promise.reject(new Error('room creation is not available in the worker')),
      consumeLimit: () => Promise.reject(new Error('room creation is not available in the worker')),
    },
    inviteSecret: config.SESSION_SECRET,
    capacity: config.ROOM_CAPACITY,
    idleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    onChange: (change) => {
      broadcaster.onChange(change);
    },
  });
  const broadcaster = new RoomBroadcaster({
    nsp: emitter.nsp,
    rooms,
    presence,
    logger,
    validate: config.DEPLOY_ENV !== 'production',
  });
  const timers = new BullMqMatchTimers({ url: config.REDIS_URL, maxRetriesPerRequest: null });
  const matchEvents = new MatchBroadcaster({
    nsp: emitter.nsp,
    validate: config.DEPLOY_ENV !== 'production',
    logger,
  });
  // Deadline and forfeit completions run here, so their win rewards are granted here.
  const ledger = new LedgerService(db);
  const rewards = new RewardService({ ledger, logger });
  // The unequip job asks the entitlements service whether a pass still opens a collection;
  // payment fulfilment here drops a player's cache once a pass is applied.
  const entitlements = new EntitlementsService({
    db,
    redis: presenceRedis,
    dailyTimeZone: config.DAILY_TZ,
    onCacheError: (err: unknown) => {
      logger.warn({ err }, 'entitlements cache unavailable; reading the database');
    },
  });
  const inventory = new InventoryService({ db, ledger, entitlements });
  const matches = new MatchService({
    db,
    rewards,
    achievements: achievementServiceOf(config, db),
    // The worker never starts matches nor scores guesses: those run on the API.
    wordSets: { answers: () => [] },
    sessions: {
      matchGuess: () => Promise.reject(new Error('guesses are not scored in the worker')),
    },
    dailyTimeZone: config.DAILY_TZ,
    rules: {
      durationSeconds: config.MATCH_DURATION_SECONDS,
      countdownSeconds: config.MATCH_COUNTDOWN_SECONDS,
      disconnectGraceSeconds: config.MATCH_DISCONNECT_GRACE_SECONDS,
    },
    roomIdleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    timers,
    isConnected: (roomId, playerId) => presence.isConnected(roomId, playerId),
    onEvents: matchEvents.publish,
    onRoomChanges: (changes) => {
      rooms.publish(changes);
    },
    onTimerError: (err: unknown) => {
      logger.warn({ err }, 'match timer not armed; the sweep will apply it');
    },
  });
  // Payment verification runs here (Backend PRD §10) once the tokens match the chain.
  let payments: PaymentVerifier | undefined;
  if (config.TREASURY_ADDRESS !== undefined && config.CHAIN_RPC_URL !== undefined) {
    const chain = createChainReader({
      chainId: config.CHAIN_ID,
      rpcUrl: config.CHAIN_RPC_URL,
      fallbackRpcUrl: config.CHAIN_RPC_URL_FALLBACK,
    });
    const tokens = new PaymentTokens({
      tokens: config.PAYMENT_TOKENS_JSON[String(config.CHAIN_ID)] ?? [],
      reader: chain,
      treasury: treasuryRequirement(config, chain),
    });
    await verifyPaymentTokens(tokens, logger);
    payments = createPaymentVerifier({
      config,
      db,
      ledger,
      logger,
      chain,
      tokens,
      treasury: config.TREASURY_ADDRESS,
      onSubscriptionChanged: (playerId) => entitlements.invalidate(playerId),
    });
  }
  const maintenance = await startJobs(config, logger, db, {
    publishRoomChanges: (changes) => {
      rooms.publish(changes);
    },
    matches,
    inventory,
    subscriptions: new SubscriptionService({
      db,
      graceDays: config.SUBSCRIPTION_GRACE_DAYS,
      maxQueuedPeriods: config.SUBSCRIPTION_MAX_QUEUED_PERIODS,
      reminderDays: config.SUBSCRIPTION_REMINDER_DAYS,
    }),
    entitlements,
    payments,
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    void Promise.allSettled([maintenance.close(), emitter.close(), timers.close()])
      .then(() => Promise.allSettled([pool.end(), presenceRedis.quit()]))
      .then(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

function achievementServiceOf(config: Config, db: Database): AchievementService {
  return new AchievementService({
    db,
    playerRefSecret: config.PLAYER_REF_SECRET,
    chainId: config.CHAIN_ID,
    minAccountAgeDays: config.ATTESTATION_MIN_ACCOUNT_AGE_DAYS,
  });
}

/**
 * The chain indexer (Backend PRD §13) over the configured streams; `undefined` (logged)
 * when nothing is configured to index.
 */
function startChainIndexer(
  config: Config,
  db: Database,
  logger: Logger,
): { stop(): Promise<void> } | undefined {
  if (config.CHAIN_RPC_URL === undefined) return undefined;
  const streams = indexerStreams({
    chainId: config.CHAIN_ID,
    walletProof: config.WALLET_PROOF_ADDRESS,
    achievementRegistry: config.ACHIEVEMENT_REGISTRY_ADDRESS,
    treasury: config.TREASURY_ADDRESS,
    tokens: (config.PAYMENT_TOKENS_JSON[String(config.CHAIN_ID)] ?? []).map((t) => t.address),
    startBlock: config.INDEXER_START_BLOCK,
  });
  if (streams.length === 0) {
    logger.warn('indexer: no contract or treasury address configured; nothing to index');
    return undefined;
  }
  const reader = createChainReader({
    chainId: config.CHAIN_ID,
    rpcUrl: config.CHAIN_RPC_URL,
    fallbackRpcUrl: config.CHAIN_RPC_URL_FALLBACK,
  });
  const indexer = new ChainIndexer({
    db,
    reader,
    chainId: config.CHAIN_ID,
    streams,
    confirmations: config.PAYMENT_CONFIRMATIONS,
    blockRange: config.INDEXER_BLOCK_RANGE,
    reorgDepth: config.INDEXER_REORG_DEPTH,
  });
  logger.info({ streams: streams.map((s) => s.name) }, 'indexer started');
  return runIndexer({
    indexer,
    pollMs: config.INDEXER_POLL_SECONDS * 1000,
    lagAlertBlocks: config.INDEXER_LAG_ALERT_BLOCKS,
    logger,
  });
}

async function startIndexer(config: Config, logger: Logger): Promise<void> {
  const { pool, db } = createDatabase(config.DATABASE_URL);
  const running = startChainIndexer(config, db, logger);
  if (running === undefined) {
    logger.fatal('indexer has nothing to index (set WALLET_PROOF_ADDRESS, …)');
    await pool.end();
    process.exit(1);
  }
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    void running
      .stop()
      .then(() => pool.end())
      .then(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

async function main(): Promise<void> {
  let config: Config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
  const logger = createLogger(config);

  switch (config.PROCESS_TYPE) {
    case 'api':
      await startApi(config, logger);
      return;
    case 'worker':
      await startWorker(config, logger);
      return;
    case 'indexer':
      await startIndexer(config, logger);
      return;
  }
}

await main();
