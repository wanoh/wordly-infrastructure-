import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../../src/db/migrate.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { checkLedgerInvariant } from '../../src/modules/economy/ledger-invariant.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}

let postgres: StartedPostgreSqlContainer | undefined;
let redis: StartedRedisContainer | undefined;
let databaseUrl: string | undefined;

/** Starts Postgres 16 + Redis 7 (same images as docker-compose) and applies migrations. */
export async function setup(project: TestProject): Promise<void> {
  [postgres, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new RedisContainer('redis:7-alpine').start(),
  ]);
  databaseUrl = postgres.getConnectionUri();
  await runMigrations(databaseUrl);
  project.provide('databaseUrl', databaseUrl);
  project.provide('redisUrl', redis.getConnectionUrl());
}

/**
 * Backend PRD §15 item 11: after the whole suite, the gem ledger invariant holds. A failure
 * fails the run (vitest reports teardown errors).
 */
export async function teardown(): Promise<void> {
  try {
    if (databaseUrl !== undefined) {
      const { pool, db } = createDatabase(databaseUrl);
      try {
        const check = await checkLedgerInvariant(db);
        if (check.discrepancies.length > 0) {
          throw new Error(
            `gem ledger invariant failed after the suite: ${JSON.stringify(check.discrepancies)}`,
          );
        }
      } finally {
        await pool.end();
      }
    }
  } finally {
    await Promise.all([redis?.stop(), postgres?.stop()]);
  }
}
