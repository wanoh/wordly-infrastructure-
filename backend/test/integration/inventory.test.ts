import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  BuyCosmeticResponse,
  ErrorEnvelope,
  GemBalanceView,
  InventoryView,
  ProfileView,
  ShopCosmeticsResponse,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiServer } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  cosmeticItems,
  equippedItems,
  gemTransactions,
  planVersions,
  playerInventory,
  players,
  subscriptions,
} from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { LedgerService } from '../../src/modules/economy/ledger.service.ts';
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
const api = createApiServer({
  config,
  logger: pino({ level: 'silent' }),
  db,
  redis,
  wordSets: new WordSets(db),
  readiness: {},
  rateLimiter: noLimits,
  matchTimers: {
    scheduleStart: () => Promise.resolve(),
    scheduleDeadline: () => Promise.resolve(),
    scheduleGrace: () => Promise.resolve(),
  },
});
const { app } = api;
const ledger = new LedgerService(db);
const entitlements = new EntitlementsService({ db, redis, dailyTimeZone: config.DAILY_TZ });

// This file's own catalogue (unique SKUs; other files add no cosmetics).
const tag = randomBytes(3).toString('hex');
const ids: Record<string, string> = {};
const item = (
  key: string,
  over: Partial<typeof cosmeticItems.$inferInsert>,
): typeof cosmeticItems.$inferInsert => ({
  sku: `t${tag}.${key}`,
  category: 'avatar',
  name: key,
  previewAsset: `/cosmetics/test/${key}.svg`,
  priceGems: 30n,
  minTier: 'explorer',
  sourceRule: 'shop',
  ...over,
});

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  const rows = await db
    .insert(cosmeticItems)
    .values([
      item('free', { priceGems: 0n }),
      item('hat', {}),
      item('frame', { category: 'profile_frame', priceGems: 40n }),
      item('plus', { category: 'keyboard_theme', priceGems: 20n, minTier: 'plus' }),
      item('retired', { active: false }),
      item('later', { availableFrom: new Date(Date.now() + 86_400_000) }),
      item('pass', {
        category: 'room_theme',
        priceGems: null,
        minTier: 'champion',
        sourceRule: 'subscription',
      }),
    ])
    .returning({ id: cosmeticItems.id, sku: cosmeticItems.sku });
  for (const r of rows) ids[r.sku.split('.')[1] ?? ''] = r.id;
});
afterAll(async () => {
  await api.close();
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  id: string;
  cookie: string;
  csrf: string;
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
  const pick = (name: string) => cookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';
  const [row] = await db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.publicHandle, body.player.handle));
  return {
    id: row?.id ?? '',
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const get = (p: Player, path: string) => request(app).get(path).set('Cookie', p.cookie);
const write = (method: 'post' | 'put' | 'patch', p: Player, path: string, body: object = {}) => {
  const agent = request(app);
  return agent[method](path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf)
    .send(body);
};
const buy = (p: Player, itemId: string | undefined, key: string = randomUUID()) =>
  write('post', p, `/v1/shop/cosmetics/${itemId ?? ''}/buy`).set('Idempotency-Key', key);
const equip = (p: Player, slot: string, itemId: string | null | undefined) =>
  write('put', p, '/v1/inventory/equipped', { slot, itemId });
const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error.code;

async function fund(p: Player, earned: bigint) {
  await ledger.post({
    playerId: p.id,
    type: 'reward_credit',
    entries: [{ bucket: 'earned', amount: earned }],
    idempotencyKey: `test:${randomUUID()}`,
    actor: { type: 'system' },
  });
}

async function inventory(p: Player) {
  const res = await get(p, '/v1/inventory');
  expect(res.status).toBe(200);
  return InventoryView.parse(res.body);
}

async function pass(p: Player, planId: 'plus' | 'champion') {
  const [version] = await db
    .select({ id: planVersions.id })
    .from(planVersions)
    .where(and(eq(planVersions.planId, planId), eq(planVersions.version, 'v1')));
  await db.insert(subscriptions).values({
    playerId: p.id,
    planVersionId: version?.id ?? '',
    status: 'active',
    periodStart: new Date(Date.now() - 86_400_000),
    periodEnd: new Date(Date.now() + 29 * 86_400_000),
  });
  await entitlements.invalidate(p.id);
}

async function endPass(p: Player) {
  await db.update(subscriptions).set({ status: 'expired' }).where(eq(subscriptions.playerId, p.id));
  await entitlements.invalidate(p.id);
}

// ---------------------------------------------------------------------------------------

describe('balance and shop', () => {
  it('shows the balance and what is on sale, with ownership and tier', async () => {
    const p = await newPlayer();
    const balance = await get(p, '/v1/economy/balance');
    expect(balance.status).toBe(200);
    expect(balance.headers['cache-control']).toBe('private, no-store');
    expect(GemBalanceView.parse(balance.body)).toEqual({
      purchased: '0',
      earned: '0',
      promo: '0',
      total: '0',
    });

    const shop = ShopCosmeticsResponse.parse((await get(p, '/v1/shop/cosmetics')).body);
    const mine = shop.items.filter((i) => i.sku.startsWith(`t${tag}.`));
    const bySku = new Map(mine.map((i) => [i.sku.split('.')[1], i]));
    // Retired, not-yet-on-sale and subscription items are not in the shop.
    expect([...bySku.keys()].sort()).toEqual(['frame', 'free', 'hat', 'plus']);
    expect(bySku.get('free')).toMatchObject({ owned: true, usable: true, purchasable: false });
    expect(bySku.get('hat')).toMatchObject({ owned: false, purchasable: true, priceGems: '30' });
    expect(bySku.get('plus')).toMatchObject({ collection: 'plus', purchasable: false });
  });
});

describe('buying', () => {
  it('spends and grants together; refuses what it must; a replay charges once', async () => {
    const p = await newPlayer();
    expect(errorOf(await buy(p, ids['hat']))).toBe('INSUFFICIENT_GEMS');
    await fund(p, 100n);

    const key = randomUUID();
    const first = await buy(p, ids['hat'], key);
    expect(first.status).toBe(201);
    const bought = BuyCosmeticResponse.parse(first.body);
    expect(bought.item).toMatchObject({ owned: true, usable: true, source: 'purchase' });
    expect(bought.balance).toMatchObject({ earned: '70', total: '70' });
    const replay = await buy(p, ids['hat'], key);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);

    expect(errorOf(await buy(p, ids['hat']))).toBe('CONFLICT'); // already owned
    expect(errorOf(await buy(p, ids['free']))).toBe('CONFLICT'); // free, already owned
    expect(errorOf(await buy(p, ids['plus']))).toBe('ENTITLEMENT_REQUIRED');
    for (const missing of [ids['retired'], ids['later'], ids['pass'], randomUUID(), 'nope']) {
      expect((await buy(p, missing)).status).toBe(404);
    }
    expect(await ledger.balance(p.id)).toEqual({ purchased: 0n, earned: 70n, promo: 0n });
  });

  it('parallel buys of one item charge once, with one key or many', async () => {
    const p = await newPlayer();
    await fund(p, 1_000n);
    const many = await Promise.all(Array.from({ length: 20 }, () => buy(p, ids['frame'])));
    expect(many.filter((r) => r.status === 201)).toHaveLength(1);
    expect(many.filter((r) => r.status !== 201).every((r) => errorOf(r) === 'CONFLICT')).toBe(true);

    const key = randomUUID();
    const same = await Promise.all(Array.from({ length: 20 }, () => buy(p, ids['hat'], key)));
    expect(same.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const spends = await db
      .select()
      .from(gemTransactions)
      .where(and(eq(gemTransactions.playerId, p.id), eq(gemTransactions.type, 'spend')));
    expect(spends).toHaveLength(2);
    expect(await ledger.balance(p.id)).toEqual({ purchased: 0n, earned: 930n, promo: 0n });
  });

  it('a bought plus item stays usable after the pass ends', async () => {
    const p = await newPlayer();
    await fund(p, 50n);
    await pass(p, 'plus');
    expect((await buy(p, ids['plus'])).status).toBe(201);
    await endPass(p);
    expect((await equip(p, 'keyboard_theme', ids['plus'])).status).toBe(200);
    const inv = await inventory(p);
    expect(inv.items.find((i) => i.id === ids['plus'])).toMatchObject({ usable: true });
  });
});

describe('equipping', () => {
  it('needs ownership and the right slot; the avatar slot is the profile avatar', async () => {
    const p = await newPlayer();
    expect(errorOf(await equip(p, 'avatar', ids['hat']))).toBe('ITEM_NOT_OWNED');
    expect(errorOf(await equip(p, 'profile_frame', ids['free']))).toBe('VALIDATION_FAILED');
    expect((await equip(p, 'nope', ids['free'])).status).toBe(400);

    const res = await equip(p, 'avatar', ids['free']);
    expect(res.status).toBe(200);
    expect(InventoryView.parse(res.body).equipped).toEqual([
      { slot: 'avatar', itemId: ids['free'] },
    ]);
    const profile = async () => ProfileView.parse((await get(p, '/v1/profile')).body);
    expect((await profile()).avatarItemId).toBe(ids['free']);

    expect((await equip(p, 'avatar', null)).status).toBe(200);
    expect((await profile()).avatarItemId).toBeNull();
    expect((await inventory(p)).equipped).toEqual([]);

    // PATCH /v1/profile goes through the same rules.
    expect(errorOf(await write('patch', p, '/v1/profile', { avatarItemId: ids['hat'] }))).toBe(
      'ITEM_NOT_OWNED',
    );
    expect((await write('patch', p, '/v1/profile', { avatarItemId: ids['free'] })).status).toBe(
      200,
    );
    expect((await inventory(p)).equipped).toEqual([{ slot: 'avatar', itemId: ids['free'] }]);
  });

  it('subscription items work only while the pass lasts; the job unequips them', async () => {
    const p = await newPlayer();
    await db
      .insert(playerInventory)
      .values({ playerId: p.id, itemId: ids['pass'] ?? '', source: 'subscription' });
    expect(errorOf(await equip(p, 'room_theme', ids['pass']))).toBe('ENTITLEMENT_REQUIRED');
    await pass(p, 'champion');
    expect((await equip(p, 'room_theme', ids['pass'])).status).toBe(200);

    // Still on the pass: the job leaves it.
    await api.inventory.unequipLapsed();
    expect((await inventory(p)).equipped).toEqual([{ slot: 'room_theme', itemId: ids['pass'] }]);

    await endPass(p);
    expect(await api.inventory.unequipLapsed()).toBeGreaterThanOrEqual(1);
    const inv = await inventory(p);
    expect(inv.equipped).toEqual([]);
    expect(inv.items.find((i) => i.id === ids['pass'])).toMatchObject({
      owned: true,
      usable: false,
      source: 'subscription',
    });
    const rows = await db.select().from(equippedItems).where(eq(equippedItems.playerId, p.id));
    expect(rows).toEqual([]);
  });
});
