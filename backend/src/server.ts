import { createApp } from './app.ts';
import { ConfigError, loadConfig, type Config } from './config/env.ts';
import { createDatabase } from './infra/db.ts';
import { createLogger } from './infra/logger.ts';
import { createRedis } from './infra/redis.ts';
import { SessionService } from './modules/identity/session.service.ts';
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

  const app = createApp({
    config,
    logger,
    readiness: {
      database: () => pool.query('select 1'),
      redis: () => redis.ping(),
    },
    sessions: new SessionService({
      db,
      secret: config.SESSION_SECRET,
      ttlSeconds: config.SESSION_TTL_SECONDS,
      touchSeconds: config.SESSION_TOUCH_SECONDS,
    }),
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'api listening');
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close(() => {
      void Promise.allSettled([pool.end(), redis.quit()]).then(() => process.exit(0));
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
