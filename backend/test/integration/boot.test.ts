import { randomBytes } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config/env.ts';
import { players, wallets } from '../../src/db/schema/index.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import {
  PG_CHECK_VIOLATION,
  PG_UNIQUE_VIOLATION,
  isConstraintViolation,
} from '../../src/db/pg-error.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { uuidv7 } from '../../src/lib/uuid.ts';
import { SessionService } from '../../src/modules/identity/session.service.ts';
import { testEnv } from '../helpers/env.ts';

const config = loadConfig(
  testEnv({ DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);

beforeAll(async () => {
  await redis.connect();
});

afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

async function expectViolation(query: PromiseLike<unknown>, code: string, constraint: string) {
  const err = await Promise.resolve(query).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(isConstraintViolation(err, code, constraint), String(err)).toBe(true);
}

const address = () => `0x${randomBytes(20).toString('hex')}`;

async function newPlayer() {
  const [player] = await db
    .insert(players)
    .values({ publicHandle: `p-${randomBytes(6).toString('hex')}` })
    .returning();
  if (!player) throw new Error('insert failed');
  return player;
}

describe('app against real Postgres + Redis', () => {
  it('GET /health/ready → 200 with both checks ok', async () => {
    const app = createApp({
      config,
      logger: pino({ level: 'silent' }),
      readiness: { database: () => pool.query('select 1'), redis: () => redis.ping() },
      sessions: new SessionService({
        db,
        secret: config.SESSION_SECRET,
        ttlSeconds: 60,
        touchSeconds: 0,
      }),
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });
});

describe('migrations', () => {
  it('are idempotent', async () => {
    await expect(runMigrations(config.DATABASE_URL)).resolves.toBeUndefined();
  });

  it('create the identity and ops tables', async () => {
    const { rows } = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' order by table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining([
        'audit_logs',
        'auth_identities',
        'consents',
        'devices',
        'feature_flags',
        'idempotency_records',
        'player_profiles',
        'players',
        'sessions',
        'wallets',
      ]),
    );
  });

  it('players get UUID v7 ids from the app', async () => {
    const player = await newPlayer();
    expect(player.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(player.status).toBe('active');
  });

  it('wallet addresses must be lowercase hex', async () => {
    const player = await newPlayer();
    const insert = (addr: string) =>
      db.insert(wallets).values({
        playerId: player.id,
        chainId: 11142220,
        address: addr,
        walletType: 'minipay_eoa',
        verification: 'asserted',
      });
    const upper = address().toUpperCase().replace('0X', '0x');
    await expectViolation(insert(upper), PG_CHECK_VIOLATION, 'wallets_address_check');
    await expectViolation(insert('0x1234'), PG_CHECK_VIOLATION, 'wallets_address_check');
  });

  it('one active wallet row per (chain, address); unlinked rows do not count', async () => {
    const [a, b] = [await newPlayer(), await newPlayer()];
    const addr = address();
    const row = (playerId: string) => ({
      playerId,
      chainId: 11142220,
      address: addr,
      walletType: 'minipay_eoa' as const,
      verification: 'asserted' as const,
    });
    const [first] = await db.insert(wallets).values(row(a.id)).returning();
    await expectViolation(
      db.insert(wallets).values(row(b.id)),
      PG_UNIQUE_VIOLATION,
      'wallets_active_address_key',
    );

    await pool.query('update wallets set unlinked_at = now() where id = $1', [first?.id]);
    await expect(db.insert(wallets).values(row(b.id))).resolves.toBeDefined();
  });

  it('rejects unknown enum values via CHECK constraints', async () => {
    await expectViolation(
      pool.query('insert into players (id, public_handle, status) values ($1, $2, $3)', [
        uuidv7(),
        'h-bad-status',
        'banned',
      ]),
      PG_CHECK_VIOLATION,
      'players_status_check',
    );
  });
});
