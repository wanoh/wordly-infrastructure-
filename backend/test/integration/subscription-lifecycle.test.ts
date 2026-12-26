import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  planVersions,
  players,
  purchaseOrders,
  subscriptionEvents,
  subscriptions,
} from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { EntitlementsService } from '../../src/modules/subscriptions/entitlements.service.ts';
import { runSubscriptionLifecycle } from '../../src/modules/subscriptions/lifecycle.ts';
import { DAY_MS } from '../../src/modules/subscriptions/period-plan.ts';
import { SubscriptionService } from '../../src/modules/subscriptions/subscription.service.ts';

/**
 * M6-2 (Backend PRD §11 jobs): the hourly lifecycle run against the real schema with a
 * movable clock — transitions, queued passes taking over, reminders at T-3 days, and the
 * entitlement cache dropped for changed players.
 */
const { pool, db } = createDatabase(inject('databaseUrl'));
const redis = createRedis(inject('redisUrl'));
let clock = new Date();
const service = new SubscriptionService({
  db,
  graceDays: 3,
  maxQueuedPeriods: 3,
  reminderDays: 3,
  now: () => clock,
});
const entitlements = new EntitlementsService({
  db,
  redis,
  dailyTimeZone: 'UTC',
  now: () => clock,
});
// The database is shared with other files running in parallel, and this file's clock runs
// weeks ahead: sweep only this file's players so their passes are left alone.
const mine: string[] = [];
const run = () =>
  runSubscriptionLifecycle({
    subscriptions: { runLifecycle: () => service.runLifecycle({ playerIds: mine }) },
    invalidate: (id) => entitlements.invalidate(id),
  });

const tag = randomBytes(3).toString('hex');
const v = { plus: '', champion: '' };

async function addVersion(planId: 'plus' | 'champion', priceMinor: bigint): Promise<string> {
  const [row] = await db
    .insert(planVersions)
    .values({
      planId,
      version: `l${tag}`,
      priceMinor,
      currency: 'USD',
      periodDays: 30,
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
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

async function newPlayer(): Promise<string> {
  const [p] = await db
    .insert(players)
    .values({ publicHandle: `life_${randomBytes(4).toString('hex')}` })
    .returning({ id: players.id });
  const id = p?.id ?? '';
  mine.push(id);
  return id;
}

/** Pays for a pass now (as the verifier would on a confirmed payment). */
async function buy(playerId: string, planVersionId: string) {
  const [order] = await db
    .insert(purchaseOrders)
    .values({
      playerId,
      kind: 'subscription',
      productRef: planVersionId,
      priceMinor: 300,
      channel: 'minipay',
      rail: 'erc20',
      chainId: 11142220,
      tokenAddress: '0x01c5c0122039549ad1493b8220cabedd739bc44e',
      tokenSymbol: 'USDC',
      tokenDecimals: 6,
      amountUnits: 3_000_000n,
      treasuryAddress: '0x7777777777777777777777777777777777777777',
      payerAddress: `0x${randomBytes(20).toString('hex')}`,
      status: 'confirming',
      idempotencyKey: randomUUID(),
      createdAt: clock,
      expiresAt: new Date(clock.getTime() + 900_000),
      updatedAt: clock,
    })
    .returning();
  if (!order) throw new Error('no order');
  const outcome = await db.transaction((tx) => service.applyPaidPeriod(tx, order));
  expect(outcome.applied).toBe(true);
}

const rowsOf = (playerId: string) =>
  db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.playerId, playerId))
    .orderBy(asc(subscriptions.periodStart));
const eventTypes = async (subscriptionId: string) =>
  (
    await db
      .select({ type: subscriptionEvents.type })
      .from(subscriptionEvents)
      .where(eq(subscriptionEvents.subscriptionId, subscriptionId))
      .orderBy(asc(subscriptionEvents.createdAt))
  ).map((e) => e.type);
const at = (start: Date, days: number) => new Date(start.getTime() + days * DAY_MS);

describe('subscriptions.lifecycle', () => {
  it('active → grace → expired, dropping the cached entitlements each time', async () => {
    const start = new Date();
    clock = start;
    const p = await newPlayer();
    await buy(p, v.plus);
    // Cache Plus now; the lifecycle run must drop it when the pass lapses.
    expect((await entitlements.get(p)).plan).toBe('plus');

    clock = at(start, 30.5);
    let r = await run();
    expect(r).toMatchObject({ graced: 1, expired: 0 });
    let [row] = await rowsOf(p);
    expect(row?.status).toBe('grace');
    expect((await entitlements.get(p)).plan).toBe('plus');

    clock = at(start, 33.5);
    r = await run();
    expect(r).toMatchObject({ expired: 1 });
    [row] = await rowsOf(p);
    expect(row?.status).toBe('expired');
    // Straight from the database, not the stale cache.
    expect((await entitlements.get(p)).plan).toBe('explorer');
    expect(await eventTypes(row?.id ?? '')).toEqual(
      expect.arrayContaining(['created', 'reminder_flagged', 'grace', 'expired']),
    );

    // Nothing left to do.
    const again = await service.runLifecycle({ playerIds: mine });
    expect(again.players).not.toContain(p);
  });

  it('a queued downgrade becomes active when the higher pass ends', async () => {
    const start = new Date();
    clock = start;
    const p = await newPlayer();
    await buy(p, v.champion);
    await buy(p, v.plus);
    clock = at(start, 30.1);
    const r = await service.runLifecycle({ playerIds: mine });
    expect(r.players).toContain(p);
    const rows = await rowsOf(p);
    expect(rows.map((x) => x.status)).toEqual(['expired', 'active']);
    expect(await eventTypes(rows[1]?.id ?? '')).toContain('activated');
    await entitlements.invalidate(p);
    expect((await entitlements.get(p)).plan).toBe('plus');
  });

  it('flags a renewal reminder at T-3 days, once, and again after a renewal', async () => {
    const start = new Date();
    clock = start;
    const p = await newPlayer();
    await buy(p, v.plus);

    clock = at(start, 26);
    await service.runLifecycle({ playerIds: mine });
    expect((await service.me(p)).renewalReminder).toBeNull();

    clock = at(start, 27.5);
    await service.runLifecycle({ playerIds: mine });
    const me = await service.me(p);
    expect(me.renewalReminder).toEqual({
      planId: 'plus',
      periodEnd: at(start, 30).toISOString(),
      graceUntil: at(start, 33).toISOString(),
    });
    const [row] = await rowsOf(p);
    await service.runLifecycle({ playerIds: mine });
    expect((await eventTypes(row?.id ?? '')).filter((t) => t === 'reminder_flagged')).toHaveLength(
      1,
    );

    // Renewing moves the end: the banner goes until the new end comes close.
    await buy(p, v.plus);
    expect((await service.me(p)).renewalReminder).toBeNull();
    clock = at(start, 57.5);
    await service.runLifecycle({ playerIds: mine });
    expect((await service.me(p)).renewalReminder?.periodEnd).toBe(at(start, 60).toISOString());
  });

  it('no reminder when reminders are off, or for a pass with a queued successor', async () => {
    const start = new Date();
    clock = start;
    const off = await newPlayer();
    await buy(off, v.plus);
    await db
      .update(subscriptions)
      .set({ remindersEnabled: false })
      .where(eq(subscriptions.playerId, off));

    const chained = await newPlayer();
    await buy(chained, v.champion);
    await buy(chained, v.plus);

    clock = at(start, 28);
    await service.runLifecycle({ playerIds: mine });
    expect((await service.me(off)).renewalReminder).toBeNull();
    const head = (await rowsOf(chained))[0];
    expect(await eventTypes(head?.id ?? '')).not.toContain('reminder_flagged');
    expect((await service.me(chained)).renewalReminder).toBeNull();

    // The queued Plus is the end of the chain: it is reminded near its own end.
    clock = at(start, 58);
    await service.runLifecycle({ playerIds: mine });
    expect((await service.me(chained)).renewalReminder).toMatchObject({ planId: 'plus' });
    const [, tail] = await rowsOf(chained);
    expect(tail?.status).toBe('active');
    expect(
      await db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(and(eq(subscriptions.playerId, chained), eq(subscriptions.status, 'pending'))),
    ).toHaveLength(0);
  });
});
