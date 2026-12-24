import { createServer } from 'node:http';
import { createApiServer } from './api.ts';
import { ConfigError, loadConfig, type Config } from './config/env.ts';
import { createDatabase } from './infra/db.ts';
import { createLogger } from './infra/logger.ts';
import { createRedis } from './infra/redis.ts';
import type { Database } from './infra/db.ts';
import { startMaintenance, type Maintenance } from './jobs/maintenance.ts';
import { RoomService, type RoomChange } from './modules/matches/room.service.ts';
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

  const server = createServer(api.app);
  const realtime = api.attachRealtime(server);
  server.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'api listening');
  });

  // Not awaited: BullMQ waits for Redis indefinitely, and the API must start without it.
  const inProcessWorker = config.WORKER_IN_API
    ? startJobs(config, logger, db, api.publishRoomChanges).catch((err: unknown) => {
        logger.error({ err }, 'in-process jobs failed to start');
        return undefined;
      })
    : undefined;

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    // Socket.IO's close also closes the HTTP server.
    void realtime.close().then(() => {
      void Promise.allSettled([inProcessWorker?.then((jobs) => jobs?.close())])
        .then(() => Promise.allSettled([pool.end(), redis.quit(), subscriber.quit()]))
        .then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

/** BullMQ schedulers and processors (Backend PRD §1). */
async function startJobs(
  config: Config,
  logger: Logger,
  db: Database,
  publishRoomChanges: (changes: readonly RoomChange[]) => void,
): Promise<Maintenance> {
  // BullMQ blocks on Redis and must retry forever, unlike the API's fail-fast client.
  const connection = { url: config.REDIS_URL, maxRetriesPerRequest: null };
  const maintenance = await startMaintenance({
    connection,
    db,
    logger,
    roomSweepEveryMs: config.ROOM_EXPIRY_SWEEP_SECONDS * 1000,
    publishRoomChanges,
  });
  logger.info({ inApi: config.PROCESS_TYPE === 'api' }, 'jobs started');
  return maintenance;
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
  const maintenance = await startJobs(config, logger, db, (changes) => {
    rooms.publish(changes);
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    void Promise.allSettled([maintenance.close(), emitter.close()])
      .then(() => Promise.allSettled([pool.end(), presenceRedis.quit()]))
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
      // The chain indexer arrives in M7.
      logger.fatal({ processType: config.PROCESS_TYPE }, 'process type not implemented yet');
      process.exit(1);
  }
}

await main();
