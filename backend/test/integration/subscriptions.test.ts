import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  ErrorEnvelope,
  MyEntitlementsView,
  MySubscriptionView,
  SubscriptionCheckoutResponse,
  SubscriptionPlansResponse,
  SubscriptionRefundView,
} from '@wordplay/schemas';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiServer } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  auditLogs,
  planVersions,
  players,
  purchaseOrders,
  refundRecords,
  subscriptionEvents,
  subscriptionPeriods,
  subscriptions,
} from '../../src/db/schema/index.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import type { TokenReader } from '../../src/infra/chain.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { LedgerService } from '../../src/modules/economy/ledger.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { RefundService } from '../../src/modules/payments/refund.service.ts';
import { EntitlementsService } from '../../src/modules/subscriptions/entitlements.service.ts';
import { DAY_MS } from '../../src/modules/subscriptions/period-plan.ts';
import { SubscriptionService } from '../../src/modules/subscriptions/subscription.service.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { testEnv } from '../helpers/env.ts';

/**
 * M6-1 (Backend PRD §5.7, §11): pass checkout, and `applyPaidPeriod` against the real
 * schema with a movable clock (the verifier calls it on a confirmed payment; see
 * payments-verify.test.ts for that path on a local chain).
 */
const ORIGIN = 'http://localhost:3000';
const TREASURY = '0x7777777777777777777777777777777777777777';
const USDC = {
  symbol: 'USDC',
  address: '0x01c5c0122039549ad1493b8220cabedd739bc44e',
  decimals: 6,
  feeCurrency: '0xbf1441ea57f43f35f713431001f35742c88071c7',
};
const config = loadConfig(
  testEnv({
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    TREASURY_ADDRESS: TREASURY,
    CHAIN_RPC_URL: 'https://rpc.invalid',
    PAYMENT_TOKENS_JSON: JSON.stringify({ '11142220': [USDC] }),
  }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const tokenReader: TokenReader = {
  tokenMetadata: () => Promise.resolve({ symbol: USDC.symbol, decimals: USDC.decimals }),
};
let clock = new Date();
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
  tokenReader,
  paymentVerifications: { enqueue: () => Promise.resolve() },
  now: () => clock,
});
const service = new SubscriptionService({
  db,
  graceDays: 3,
  maxQueuedPeriods: 3,
  now: () => clock,
});

const entitlements = new EntitlementsService({
  db,
  redis,
  dailyTimeZone: 'UTC',
  now: () => clock,
});
/** The plan in force at `clock` (sessions expire when the clock jumps weeks ahead). */
const planNow = async (playerId: string) => {
  await entitlements.invalidate(playerId);
  return (await entitlements.get(playerId)).plan;
};

const tag = randomBytes(3).toString('hex');
/** Priced test versions ($3 Plus, $6 Champion, 30 days), newer than the seeded v1. */
const v: Record<'plus' | 'champion', string> = { plus: '', champion: '' };
let unpricedPlus = '';

async function addVersion(planId: 'plus' | 'champion', priceMinor: bigint): Promise<string> {
  const [row] = await db
    .insert(planVersions)
    .values({
      planId,
      version: `t${tag}`,
      priceMinor,
      currency: 'USD',
      periodDays: 30,
      // Newer than any seeded version so the plan list shows it.
      activeFrom: new Date(Date.now() - 1000),
    })
    .returning({ id: planVersions.id });
  if (!row) throw new Error('no version');
  await db.execute(sql`
    insert into plan_features (plan_version_id, feature_key, value)
    select ${row.id}, f.feature_key, f.value from plan_features f
    join plan_versions pv on pv.id = f.plan_version_id
    where pv.plan_id = ${planId} and pv.version = 'v1'`);
  return row.id;
}

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  v.plus = await addVersion('plus', 300n);
  v.champion = await addVersion('champion', 600n);
  const [seeded] = await db
    .select({ id: planVersions.id })
    .from(planVersions)
    .where(and(eq(planVersions.planId, 'plus'), eq(planVersions.version, 'v1')));
  unpricedPlus = seeded?.id ?? '';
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
  const res = await request(api.app)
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

const checkout = (p: Player, planVersionId: string, key = randomUUID()) =>
  request(api.app)
    .post('/v1/subscriptions/checkout')
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf)
    .set('Idempotency-Key', key)
    .send({ planVersionId, tokenSymbol: 'USDC' });

/** A paid pass order as the verifier would hand it over. */
async function paidOrder(p: Player, planVersionId: string) {
  const res = await checkout(p, planVersionId);
  expect(res.status).toBe(201);
  const { order } = SubscriptionCheckoutResponse.parse(res.body);
  const [row] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, order.orderId));
  if (!row) throw new Error('no order');
  return row;
}

/** A paid pass order written directly (when the clock is past the test session's life). */
async function directOrder(p: Player, planVersionId: string) {
  const [row] = await db
    .insert(purchaseOrders)
    .values({
      playerId: p.id,
      kind: 'subscription',
      productRef: planVersionId,
      priceMinor: 300,
      channel: 'minipay',
      rail: 'erc20',
      chainId: 11142220,
      tokenAddress: USDC.address,
      tokenSymbol: USDC.symbol,
      tokenDecimals: USDC.decimals,
      amountUnits: 3_000_000n,
      treasuryAddress: TREASURY,
      payerAddress: `0x${randomBytes(20).toString('hex')}`,
      status: 'confirming',
      idempotencyKey: randomUUID(),
      createdAt: clock,
      expiresAt: new Date(clock.getTime() + 900_000),
      updatedAt: clock,
    })
    .returning();
  if (!row) throw new Error('no order');
  return row;
}

const apply = (order: typeof purchaseOrders.$inferSelect) =>
  db.transaction((tx) => service.applyPaidPeriod(tx, order));

const rowsOf = (playerId: string) =>
  db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.playerId, playerId))
    .orderBy(asc(subscriptions.periodStart));

const days = (a: Date, b: Date) => (b.getTime() - a.getTime()) / DAY_MS;
const later = (d: number) => {
  clock = new Date(clock.getTime() + d * DAY_MS);
};

// ---------------------------------------------------------------------------------------

describe('GET /v1/subscriptions/plans', () => {
  it('lists the current version of each plan with price and features', async () => {
    // The module's clock may predate the versions beforeAll published (slow machines).
    clock = new Date();
    const res = await request(api.app).get('/v1/subscriptions/plans');
    expect(res.status).toBe(200);
    const { plans } = SubscriptionPlansResponse.parse(res.body);
    expect(plans.map((x) => x.planId)).toEqual(['explorer', 'plus', 'champion']);
    expect(plans[0]).toMatchObject({ purchasable: false, priceMinor: null });
    // Other files publish Plus versions too (shared database): the newest one is current.
    const [newest] = await db
      .select()
      .from(planVersions)
      .where(
        and(
          eq(planVersions.planId, 'plus'),
          sql`${planVersions.activeFrom} <= ${clock}`,
          sql`(${planVersions.activeTo} is null or ${planVersions.activeTo} > ${clock})`,
        ),
      )
      .orderBy(desc(planVersions.activeFrom))
      .limit(1);
    expect(plans[1]).toMatchObject({
      planVersionId: newest?.id,
      priceMinor: newest?.priceMinor === null ? null : Number(newest?.priceMinor),
      periodDays: newest?.periodDays,
      purchasable: newest?.priceMinor !== null,
    });
    expect(plans[2]?.features['cosmetics.collections']).toContain('premium');
  });
});

describe('POST /v1/subscriptions/checkout', () => {
  it('quotes a pass order with a preview, the plan and the fee currency', async () => {
    clock = new Date();
    const p = await newPlayer();
    const key = randomUUID();
    const res = await checkout(p, v.plus, key);
    expect(res.status).toBe(201);
    const body = SubscriptionCheckoutResponse.parse(res.body);
    expect(body.order).toMatchObject({
      kind: 'subscription',
      status: 'created',
      priceMinor: 300,
      amountUnits: '3000000',
      plan: { planId: 'plus', planVersionId: v.plus, periodDays: 30 },
      token: { symbol: 'USDC', feeCurrency: USDC.feeCurrency },
    });
    expect(body.order.gems).toBeUndefined();
    expect(body.preview).toMatchObject({ effect: 'new', planId: 'plus', convertedDays: 0 });
    expect(days(new Date(body.preview.startsAt), new Date(body.preview.endsAt))).toBe(30);

    // Same key → same order; nothing is applied until the payment is confirmed.
    const again = await checkout(p, v.plus, key);
    expect(SubscriptionCheckoutResponse.parse(again.body).order.orderId).toBe(body.order.orderId);
    expect(await rowsOf(p.id)).toHaveLength(0);
    const polled = await request(api.app)
      .get(`/v1/purchases/${body.order.orderId}`)
      .set('Cookie', p.cookie);
    expect(polled.body).toMatchObject({ plan: { planId: 'plus' } });
  });

  it('refuses a version without a price (D-04) and Explorer', async () => {
    const p = await newPlayer();
    const res = await checkout(p, unpricedPlus);
    expect(res.status).toBe(404);
    expect(ErrorEnvelope.parse(res.body).error.code).toBe('NOT_FOUND');
    expect((await checkout(p, randomUUID())).status).toBe(404);
  });

  it('refuses a fourth waiting period before taking money', async () => {
    clock = new Date();
    const p = await newPlayer();
    for (let i = 0; i < 4; i++) {
      const outcome = await apply(await paidOrder(p, v.plus));
      expect(outcome.applied).toBe(true);
      // The first starts now; three more wait.
    }
    const res = await checkout(p, v.plus);
    expect(res.status).toBe(409);
    expect(ErrorEnvelope.parse(res.body).error).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'queue_full', maxQueued: 3 },
    });
  });
});

describe('applyPaidPeriod', () => {
  it('new, then stack after the end; a replay changes nothing', async () => {
    clock = new Date();
    const p = await newPlayer();
    const first = await paidOrder(p, v.plus);
    expect(await apply(first)).toMatchObject({ applied: true, effect: 'new' });
    const second = await paidOrder(p, v.plus);
    expect(await apply(second)).toMatchObject({ applied: true, effect: 'stack' });
    await apply(second);

    const [row] = await rowsOf(p.id);
    expect(row?.status).toBe('active');
    expect(days(row?.periodStart ?? clock, row?.periodEnd ?? clock)).toBe(60);
    expect(days(row?.periodEnd ?? clock, row?.graceUntil ?? clock)).toBe(3);
    const periods = await db
      .select()
      .from(subscriptionPeriods)
      .where(eq(subscriptionPeriods.subscriptionId, row?.id ?? ''));
    expect(periods).toHaveLength(2);

    const me = MySubscriptionView.parse(
      (await request(api.app).get('/v1/subscriptions/me').set('Cookie', p.cookie)).body,
    );
    expect(me).toMatchObject({ plan: 'plus', status: 'active', remindersEnabled: true });
    expect(me.queuedPeriods).toHaveLength(1);
    expect(me.queuedPeriods[0]).toMatchObject({ planId: 'plus', days: 30, source: 'purchase' });
  });

  it('upgrade converts remaining Plus value into Champion days and starts now', async () => {
    clock = new Date();
    const p = await newPlayer();
    await apply(await paidOrder(p, v.plus));
    later(10);
    // 20 Plus days left at $3/30d = $2 → 10 Champion days at $6/30d.
    const preview = SubscriptionCheckoutResponse.parse((await checkout(p, v.champion)).body);
    expect(preview.preview).toMatchObject({ effect: 'upgrade', convertedDays: 10 });
    const order = await paidOrder(p, v.champion);
    expect(await apply(order)).toMatchObject({ applied: true, effect: 'upgrade' });

    const [plus, champion] = await rowsOf(p.id);
    expect(plus?.status).toBe('expired');
    expect(plus?.periodEnd.getTime()).toBe(clock.getTime());
    expect(champion?.status).toBe('active');
    expect(champion?.periodStart.getTime()).toBe(clock.getTime());
    expect(days(clock, champion?.periodEnd ?? clock)).toBe(40);
    const periods = await db
      .select()
      .from(subscriptionPeriods)
      .where(eq(subscriptionPeriods.orderId, order.id))
      .orderBy(asc(subscriptionPeriods.startsAt));
    expect(periods.map((x) => [x.source, x.days])).toEqual([
      ['upgrade_conversion', 10],
      ['purchase', 30],
    ]);
    const ent = MyEntitlementsView.parse(
      (await request(api.app).get('/v1/me/entitlements').set('Cookie', p.cookie)).body,
    );
    expect(ent.plan).toBe('champion');
  });

  it('downgrade queues after the current pass; a later renewal pushes it back', async () => {
    clock = new Date();
    const p = await newPlayer();
    await apply(await paidOrder(p, v.champion));
    expect(await apply(await paidOrder(p, v.plus))).toMatchObject({ effect: 'downgrade' });
    let [champion, plus] = await rowsOf(p.id);
    expect(plus?.status).toBe('pending');
    expect(plus?.periodStart.getTime()).toBe(champion?.periodEnd.getTime());
    // No grace between them: the queued pass follows at once.
    expect(champion?.graceUntil?.getTime()).toBe(champion?.periodEnd.getTime());

    // Renewing Champion pushes the queued Plus 30 days back, periods included.
    expect(await apply(await paidOrder(p, v.champion))).toMatchObject({ effect: 'stack' });
    [champion, plus] = await rowsOf(p.id);
    expect(days(clock, champion?.periodEnd ?? clock)).toBe(60);
    expect(plus?.periodStart.getTime()).toBe(champion?.periodEnd.getTime());
    expect(days(plus?.periodEnd ?? clock, plus?.graceUntil ?? clock)).toBe(3);
    const [queued] = await db
      .select()
      .from(subscriptionPeriods)
      .where(eq(subscriptionPeriods.subscriptionId, plus?.id ?? ''));
    expect(queued?.startsAt.getTime()).toBe(plus?.periodStart.getTime());

    // When Champion ends, entitlements switch to the queued Plus even before any job runs.
    later(61);
    expect(await planNow(p.id)).toBe('plus');
    expect(await service.me(p.id)).toMatchObject({ plan: 'plus', status: 'active' });
  });

  it('renewing in grace starts from now; a lapsed pass expires on the next purchase', async () => {
    clock = new Date();
    const p = await newPlayer();
    await apply(await paidOrder(p, v.plus));
    later(31);
    expect(await service.me(p.id)).toMatchObject({ plan: 'plus', status: 'grace' });
    expect(await planNow(p.id)).toBe('plus');
    expect(await apply(await directOrder(p, v.plus))).toMatchObject({ effect: 'stack' });
    const [row] = await rowsOf(p.id);
    expect(days(clock, row?.periodEnd ?? clock)).toBe(30);

    later(40);
    expect(await apply(await directOrder(p, v.champion))).toMatchObject({ effect: 'new' });
    const rows = await rowsOf(p.id);
    expect(rows.map((r) => r.status)).toEqual(['expired', 'active']);
    const events = await db
      .select({ type: subscriptionEvents.type })
      .from(subscriptionEvents)
      .where(eq(subscriptionEvents.subscriptionId, rows[0]?.id ?? ''));
    expect(events.map((e) => e.type)).toContain('expired');
  });

  it('a fourth waiting period that slips past checkout goes to review', async () => {
    clock = new Date();
    const p = await newPlayer();
    const orders = [];
    // Quote all five first (each checkout alone is within the limit), then pay them.
    for (let i = 0; i < 5; i++) orders.push(await paidOrder(p, v.plus));
    const outcomes = [];
    for (const o of orders) outcomes.push(await apply(o));
    expect(outcomes.slice(0, 4).every((o) => o.applied)).toBe(true);
    expect(outcomes[4]).toEqual({ applied: false, reason: 'queue_full' });
  });
});

const postMe = (p: Player, path: string, body: object = {}) =>
  request(api.app)
    .post(`/v1/subscriptions/me/${path}`)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf)
    .send(body);

describe('POST /v1/subscriptions/me/cancel (stop reminders)', () => {
  it('turns reminders off on every open pass, keeps the pass, and repeats harmlessly', async () => {
    clock = new Date();
    const p = await newPlayer();
    await apply(await paidOrder(p, v.champion));
    await apply(await paidOrder(p, v.plus)); // queued downgrade: two open rows
    expect((await service.me(p.id)).remindersEnabled).toBe(true);

    const res = await postMe(p, 'cancel');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const view = MySubscriptionView.parse(res.body);
    expect(view).toMatchObject({ plan: 'champion', status: 'active', remindersEnabled: false });
    const rows = await rowsOf(p.id);
    expect(rows.map((r) => [r.status, r.remindersEnabled])).toEqual([
      ['active', false],
      ['pending', false],
    ]);
    expect(await planNow(p.id)).toBe('champion');

    expect((await postMe(p, 'cancel')).status).toBe(200);
    const mine = await db
      .select({ id: subscriptionEvents.id })
      .from(subscriptionEvents)
      .innerJoin(subscriptions, eq(subscriptions.id, subscriptionEvents.subscriptionId))
      .where(
        and(eq(subscriptions.playerId, p.id), eq(subscriptionEvents.type, 'reminders_stopped')),
      );
    expect(mine).toHaveLength(2); // once per row, not again on the repeat
  });

  it('needs a session and CSRF', async () => {
    const anonymous = await request(api.app)
      .post('/v1/subscriptions/me/cancel')
      .set('Origin', ORIGIN);
    expect(anonymous.status).toBe(401);
    const p = await newPlayer();
    const noCsrf = await request(api.app)
      .post('/v1/subscriptions/me/cancel')
      .set('Origin', ORIGIN)
      .set('Cookie', p.cookie);
    expect(noCsrf.status).toBe(403);
  });
});

describe('POST /v1/subscriptions/me/refund-request', () => {
  it('records a request for the latest paid pass, once, and shows it on /me', async () => {
    clock = new Date();
    const p = await newPlayer();
    expect((await postMe(p, 'refund-request', { reason: 'Bought by mistake' })).status).toBe(404);

    const order = await paidOrder(p, v.plus);
    await apply(order);
    await db
      .update(purchaseOrders)
      .set({ status: 'fulfilled' })
      .where(eq(purchaseOrders.id, order.id));

    expect((await postMe(p, 'refund-request', { reason: 'x' })).status).toBe(400);
    const res = await postMe(p, 'refund-request', { reason: 'Bought by mistake' });
    expect(res.status).toBe(201);
    expect(SubscriptionRefundView.parse(res.body)).toMatchObject({
      orderId: order.id,
      status: 'requested',
    });
    const again = await postMe(p, 'refund-request', { reason: 'Bought by mistake' });
    expect(again.status).toBe(409);

    const me = await service.me(p.id);
    expect(me.refundRequest).toMatchObject({ orderId: order.id, status: 'requested' });
    // Only a request: the pass keeps running until finance decides.
    expect(me).toMatchObject({ plan: 'plus', status: 'active' });

    const [refund] = await db
      .select()
      .from(refundRecords)
      .where(eq(refundRecords.orderId, order.id));
    expect(refund?.requestedBy).toBe(`player:${p.id}`);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.targetId, refund?.id ?? ''), eq(auditLogs.action, 'refund.requested')),
      );
    expect(audit).toMatchObject({ actorType: 'player', actorId: p.id });

    // Approving a pass refund waits for the policy (D-11).
    const refunds = new RefundService({ db, ledger: new LedgerService(db) });
    await expect(
      refunds.approve(refund?.id ?? '', {}, { adminId: 'finance-1' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'policy_pending' },
    });
  });

  it("never touches another player's order", async () => {
    clock = new Date();
    const owner = await newPlayer();
    const order = await paidOrder(owner, v.plus);
    await db
      .update(purchaseOrders)
      .set({ status: 'fulfilled' })
      .where(eq(purchaseOrders.id, order.id));
    const refunds = new RefundService({ db, ledger: new LedgerService(db) });
    const other = await newPlayer();
    await expect(
      refunds.request({ orderId: order.id, reason: 'not mine' }, { playerId: other.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
