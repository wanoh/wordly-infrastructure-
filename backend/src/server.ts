import { createApiApp } from './api.ts';
import { ConfigError, loadConfig, type Config } from './config/env.ts';
import { createDatabase } from './infra/db.ts';
import { createLogger } from './infra/logger.ts';
import { createRedis } from './infra/redis.ts';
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

  const app = createApiApp({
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

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'api listening');
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close(() => {
      void Promise.allSettled([pool.end(), redis.quit(), subscriber.quit()]).then(() =>
        process.exit(0),
      );
    });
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
    case 'indexer':
      // BullMQ workers arrive in M4; the chain indexer in M7.
      logger.fatal({ processType: config.PROCESS_TYPE }, 'process type not implemented yet');
      process.exit(1);
  }
}

await main();
