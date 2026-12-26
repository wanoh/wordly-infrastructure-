import { randomBytes } from 'node:crypto';
import {
  AuthSessionResponse,
  MyEntitlementsView,
  StatsView,
  type EntitlementsView,
  type Features,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  planFeatures,
  planVersions,
  players,
  subscriptions,
  usageCounters,
} from '../../src/db/schema/index.ts';
import { seedGames } from '../../src/db/seeds/games.ts';
import {
  latestSeedVersion,
  PLAN_SEEDS,
  seedPlans,
  type PlanSeed,
} from '../../src/db/seeds/plans.ts';
import { AppError } from '../../src/http/errors.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { EntitlementsService } from '../../src/modules/subscriptions/entitlements.service.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
const config = loadConfig(
  testEnv({ DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const app = createApiApp({
  config,
  logger: pino({ level: 'silent' }),
  db,
  redis,
  wordSets: new WordSets(db),
  readiness: {},
  rateLimiter: noLimits,
});
const service = new EntitlementsService({ db, redis, dailyTimeZone: 'UTC' });

const DAY = 86_400_000;
const explorerFeatures = (): Features => {
  const seed = PLAN_SEEDS.find((p) => p.id === 'explorer');
  if (seed === undefined) throw new Error('no explorer seed');
  return latestSeedVersion(seed).features;
};

beforeAll(async () => {
  await redis.connect();
  await seedGames(db);
  await seedPlans(db);
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

interface Player {
  id: string;
  cookie: string;
}

async function newPlayer(): Promise<Player> {
  const res = await request(app)
    .post('/v1/auth/minipay/session')
    .set('Origin', ORIGIN)
    .send({ address: `0x${randomBytes(20).toString('hex')}`, chainId: 11142220 });
  expect(res.status).toBe(200);
  const body = AuthSessionResponse.parse(res.body);
  const cookies = ([] as string[]).concat(
    (res.headers['set-cookie'] as string[] | undefined) ?? [],
  );
  const session = cookies.find((c) => c.startsWith('wp_session='))?.split(';')[0] ?? '';
  const [row] = await db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.publicHandle, body.player.handle));
  return { id: row?.id ?? '', cookie: session };
}

async function versionId(planId: 'plus' | 'champion', version = 'v1'): Promise<string> {
  const [row] = await db
    .select({ id: planVersions.id })
    .from(planVersions)
    .where(and(eq(planVersions.planId, planId), eq(planVersions.version, version)));
  if (row === undefined) throw new Error(`no ${planId} ${version}`);
  return row.id;
}

async function subscribe(
  playerId: string,
  planVersionId: string,
  over: Partial<typeof subscriptions.$inferInsert> = {},
) {
  const now = Date.now();
  await db.insert(subscriptions).values({
    playerId,
    planVersionId,
    status: 'active',
    periodStart: new Date(now - DAY),
    periodEnd: new Date(now + 29 * DAY),
    ...over,
  });
}

const myEntitlements = async (p: Player) => {
  const res = await request(app).get('/v1/me/entitlements').set('Cookie', p.cookie);
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toBe('private, no-store');
  return MyEntitlementsView.parse(res.body);
};
const entitlementsOf = async (p: Player): Promise<EntitlementsView> => {
  const view = await myEntitlements(p);
  return {
    plan: view.plan,
    features: view.features,
    ...(view.activeUntil !== undefined && { activeUntil: view.activeUntil }),
  };
};

describe('seed:plans', () => {
  it('D-04: Plus and Champion v2 are priced, with the v1 features', async () => {
    const v2 = await db
      .select()
      .from(planVersions)
      .where(eq(planVersions.version, 'v2'))
      .orderBy(planVersions.planId);
    expect(v2.map((v) => [v.planId, v.priceMinor, v.currency, v.periodDays])).toEqual([
      ['champion', 399n, 'USD', 30],
      ['plus', 199n, 'USD', 30],
    ]);
    for (const v of v2) {
      const features = await db
        .select()
        .from(planFeatures)
        .where(eq(planFeatures.planVersionId, v.id));
      expect(features).toHaveLength(7);
    }
  });

  it('is idempotent, including when runs overlap', async () => {
    const runs = await Promise.all([seedPlans(db), seedPlans(db), seedPlans(db)]);
    expect(runs.map((r) => r.versionsCreated)).toEqual([0, 0, 0]);
    const versions = await db.select().from(planVersions).where(eq(planVersions.version, 'v1'));
    expect(versions.map((v) => v.planId).sort()).toEqual(['champion', 'explorer', 'plus']);
  });

  it('refuses to rewrite an existing version', async () => {
    const rewrite = (
      id: string,
      change: (v: PlanSeed['versions'][number]) => PlanSeed['versions'][number],
    ) => PLAN_SEEDS.map((p) => (p.id === id ? { ...p, versions: p.versions.map(change) } : p));
    const features = rewrite('explorer', (v) => ({
      ...v,
      features: { ...v.features, 'practice.daily_limit': 99 },
    }));
    await expect(seedPlans(db, features)).rejects.toThrow(/immutable/);
    // A price is part of a version too: repricing is a new version, never an edit.
    const price = rewrite('plus', (v) => (v.version === 'v2' ? { ...v, priceMinor: 249n } : v));
    await expect(seedPlans(db, price)).rejects.toThrow(/immutable/);
    const [explorer] = await db
      .select({ value: planFeatures.value })
      .from(planFeatures)
      .innerJoin(planVersions, eq(planVersions.id, planFeatures.planVersionId))
      .where(
        and(
          eq(planVersions.planId, 'explorer'),
          eq(planFeatures.featureKey, 'practice.daily_limit'),
        ),
      );
    expect(explorer?.value).toBe(10);
  });
});

describe('GET /v1/me/entitlements', () => {
  it('needs a session', async () => {
    const res = await request(app).get('/v1/me/entitlements');
    expect(res.status).toBe(401);
  });

  it('a new player is on Explorer with the D-15 defaults', async () => {
    const p = await newPlayer();
    expect(await entitlementsOf(p)).toEqual({ plan: 'explorer', features: explorerFeatures() });
  });

  it('a live Plus pass overrides Explorer and reports when it ends', async () => {
    const p = await newPlayer();
    const end = new Date(Date.now() + 10 * DAY);
    await subscribe(p.id, await versionId('plus'), { periodEnd: end });
    const view = await entitlementsOf(p);
    expect(view).toMatchObject({ plan: 'plus', activeUntil: end.toISOString() });
    expect(view.features).toMatchObject({
      'practice.daily_limit': null,
      'stats.level': 'advanced',
      'history.days': 365,
    });
  });

  it('grace keeps the pass until grace_until', async () => {
    const p = await newPlayer();
    const now = Date.now();
    const grace = new Date(now + 2 * DAY);
    await subscribe(p.id, await versionId('champion'), {
      status: 'grace',
      periodStart: new Date(now - 31 * DAY),
      periodEnd: new Date(now - DAY),
      graceUntil: grace,
    });
    expect(await entitlementsOf(p)).toMatchObject({
      plan: 'champion',
      activeUntil: grace.toISOString(),
    });
  });

  it('a lapsed pass gives Explorer even before the expiry job updates its status', async () => {
    const p = await newPlayer();
    const now = Date.now();
    await subscribe(p.id, await versionId('plus'), {
      periodStart: new Date(now - 31 * DAY),
      periodEnd: new Date(now - DAY),
    });
    expect((await entitlementsOf(p)).plan).toBe('explorer');
  });

  it('non-live statuses never grant anything', async () => {
    const p = await newPlayer();
    await subscribe(p.id, await versionId('plus'), { status: 'refunded' });
    await subscribe(p.id, await versionId('plus'), { status: 'pending' });
    expect((await entitlementsOf(p)).plan).toBe('explorer');
  });

  it('the database allows only one live subscription per player', async () => {
    const p = await newPlayer();
    await subscribe(p.id, await versionId('plus'));
    await expect(subscribe(p.id, await versionId('champion'))).rejects.toThrow();
  });

  it('a pass keeps its own version when a newer version is published', async () => {
    const p = await newPlayer();
    await subscribe(p.id, await versionId('plus'));
    const [v2] = await db
      .insert(planVersions)
      .values({
        planId: 'plus',
        version: `v2-${randomBytes(3).toString('hex')}`,
        periodDays: 30,
        activeFrom: new Date(Date.now() - 1000),
      })
      .returning({ id: planVersions.id });
    if (v2 === undefined) throw new Error('no v2');
    await db.insert(planFeatures).values({
      planVersionId: v2.id,
      featureKey: 'history.days',
      value: 90,
    });
    expect((await entitlementsOf(p)).features['history.days']).toBe(365);
  });

  it('advanced stats for a pass holder include the guess distribution', async () => {
    const p = await newPlayer();
    await subscribe(p.id, await versionId('plus'));
    const res = await request(app).get('/v1/stats/me?gameId=classic5').set('Cookie', p.cookie);
    const stats = StatsView.parse(res.body);
    expect(stats.level).toBe('advanced');
    expect(stats.guessDistribution).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('cache (60 s, Redis)', () => {
  it('serves the cached view until invalidated', async () => {
    const p = await newPlayer();
    expect((await service.get(p.id)).plan).toBe('explorer');
    await subscribe(p.id, await versionId('plus'));
    expect((await service.get(p.id)).plan).toBe('explorer');
    const ttl = await redis.ttl(`wordplay:entitlements:v1:${p.id}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
    await service.invalidate(p.id);
    expect((await service.get(p.id)).plan).toBe('plus');
  });

  it('falls back to the database when Redis fails', async () => {
    const p = await newPlayer();
    const errors: unknown[] = [];
    const broken = {
      get: () => Promise.reject(new Error('down')),
      set: () => Promise.reject(new Error('down')),
      del: () => Promise.reject(new Error('down')),
    } as unknown as Redis;
    const offline = new EntitlementsService({
      db,
      redis: broken,
      dailyTimeZone: 'UTC',
      onCacheError: (e) => errors.push(e),
    });
    expect((await offline.get(p.id)).plan).toBe('explorer');
    expect(errors).toHaveLength(2);
  });
});

describe("today's usage", () => {
  it('starts at zero, counts each unit used, and is never served from the cache', async () => {
    const p = await newPlayer();
    const before = await myEntitlements(p);
    expect(before.usage['practice.daily_limit']).toMatchObject({
      used: 0,
      limit: explorerFeatures()['practice.daily_limit'],
    });
    expect(Date.parse(before.usage['practice.daily_limit'].resetsAt)).toBeGreaterThan(Date.now());
    await service.consumeLimit(db, p.id, 'practice.daily_limit');
    await service.consumeLimit(db, p.id, 'rooms.create_daily_limit');
    await service.consumeLimit(db, p.id, 'rooms.create_daily_limit');
    const after = await myEntitlements(p);
    expect(after.usage['practice.daily_limit'].used).toBe(1);
    expect(after.usage['rooms.create_daily_limit'].used).toBe(2);
  });
});

describe('consumeLimit', () => {
  it('20 concurrent uses of a limit of 3 → exactly 3 succeed', async () => {
    const p = await newPlayer();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => service.consumeLimit(db, p.id, 'rooms.create_daily_limit')),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(3);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason).toBeInstanceOf(AppError);
        expect((r.reason as AppError).code).toBe('LIMIT_REACHED');
        expect((r.reason as AppError).details).toMatchObject({
          feature: 'rooms.create_daily_limit',
          limit: 3,
        });
      }
    }
    const [row] = await db
      .select({ count: usageCounters.count })
      .from(usageCounters)
      .where(
        and(
          eq(usageCounters.playerId, p.id),
          eq(usageCounters.featureKey, 'rooms.create_daily_limit'),
        ),
      );
    expect(row?.count).toBe(3);
  });

  it('unlimited for a pass holder (still counted)', async () => {
    const p = await newPlayer();
    await subscribe(p.id, await versionId('plus'));
    const used = [];
    for (let i = 0; i < 12; i++) {
      used.push(await service.consumeLimit(db, p.id, 'practice.daily_limit'));
    }
    expect(used.at(-1)).toEqual({ used: 12, limit: null });
  });

  it('a rolled-back transaction returns the unit', async () => {
    const p = await newPlayer();
    await db
      .transaction(async (tx) => {
        await service.consumeLimit(tx, p.id, 'rooms.create_daily_limit');
        throw new Error('handler failed');
      })
      .catch(() => undefined);
    expect(await service.consumeLimit(db, p.id, 'rooms.create_daily_limit')).toEqual({
      used: 1,
      limit: 3,
    });
  });
});
