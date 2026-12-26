import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  PurchaseOrderView,
  SubscriptionCheckoutResponse,
} from '@wordplay/schemas';
import { and, eq, sql } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiServer, type ApiServer } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  gemProducts,
  gemTransactions,
  planVersions,
  players,
  purchaseEvents,
  purchaseOrders,
  unmatchedPayments,
  usedPaymentTxs,
  wallets,
} from '../../src/db/schema/index.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { LedgerService } from '../../src/modules/economy/ledger.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import type { PaymentVerifier } from '../../src/modules/payments/payment-verifier.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { testEnv } from '../helpers/env.ts';
import { startLocalChain, type LocalChain } from '../helpers/local-chain.ts';

/**
 * Backend PRD §10 end to end on a local Hardhat node (chain id 11142220) with MockERC20
 * tokens at 18 (USDm) and 6 (USDC) decimals: real viem reads, real receipts and logs.
 */
const ORIGIN = 'http://localhost:3000';
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};

let chain: LocalChain;
let api: ApiServer;
let verifier: PaymentVerifier;
let usdm: `0x${string}`;
let usdc: `0x${string}`;
let treasury: `0x${string}`;
const { pool, db } = createDatabase(inject('databaseUrl'));
const redis = createRedis(inject('redisUrl'));
const ledger = new LedgerService(db);
const tag = randomBytes(3).toString('hex');
let packId: string;
// Hardhat dev accounts: 0 deploys, 19 is the treasury, the rest are players.
let nextAccount = 1;
const account = () => {
  const a = chain.accounts[nextAccount];
  nextAccount += 1;
  if (a === undefined) throw new Error('out of dev accounts');
  return a;
};

beforeAll(async () => {
  chain = await startLocalChain();
  usdm = await chain.deployToken('USDm', 18);
  usdc = await chain.deployToken('USDC', 6);
  const t = chain.accounts[19];
  if (t === undefined) throw new Error('no treasury account');
  treasury = t;
  const config = loadConfig(
    testEnv({
      DATABASE_URL: inject('databaseUrl'),
      REDIS_URL: inject('redisUrl'),
      TREASURY_ADDRESS: treasury,
      CHAIN_RPC_URL: chain.url,
      PAYMENT_TOKENS_JSON: JSON.stringify({
        '11142220': [
          { symbol: 'USDm', address: usdm, decimals: 18 },
          { symbol: 'USDC', address: usdc, decimals: 6 },
        ],
      }),
      PAYMENT_CONFIRMATIONS: '3',
    }),
  );
  await redis.connect();
  api = createApiServer({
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
    // The worker's queue is not under test: the verifier is called directly.
    paymentVerifications: { enqueue: () => Promise.resolve() },
  });
  if (api.paymentVerifier === undefined) throw new Error('payments not configured');
  verifier = api.paymentVerifier;
  // Real symbol()/decimals() against the deployed mocks.
  expect(await api.paymentTokens.verify()).toBe('verified');
  const [pack] = await db
    .insert(gemProducts)
    .values({ sku: `t${tag}.pack`, gems: 500n, bonusGems: 50n, priceMinor: 499 })
    .returning({ id: gemProducts.id });
  packId = pack?.id ?? '';
}, 180_000);

afterAll(async () => {
  await api.close();
  await chain.stop();
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  id: string;
  address: `0x${string}`;
  cookie: string;
  csrf: string;
}

async function newPlayer(address: `0x${string}` = account()): Promise<Player> {
  const res = await request(api.app)
    .post('/v1/auth/minipay/session')
    .set('Origin', ORIGIN)
    .send({ address, chainId: 11142220 });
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
    address,
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const post = (p: Player, path: string, body: object) =>
  request(api.app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf)
    .send(body);

async function order(p: Player, tokenSymbol: 'USDm' | 'USDC'): Promise<PurchaseOrderView> {
  const res = await post(p, '/v1/purchases', {
    kind: 'gem_pack',
    productId: packId,
    tokenSymbol,
  }).set('Idempotency-Key', randomUUID());
  expect(res.status).toBe(201);
  return PurchaseOrderView.parse(res.body);
}

async function pay(p: Player, o: PurchaseOrderView, value = BigInt(o.amountUnits)) {
  await chain.mint(o.token.address, p.address, value);
  return chain.transfer(o.token.address, p.address, o.to, value);
}

async function submit(p: Player, o: PurchaseOrderView, txHash: string) {
  const res = await post(p, `/v1/purchases/${o.orderId}/submit`, { txHash });
  expect(res.status).toBe(200);
}

const statusOf = async (orderId: string) =>
  (await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId)))[0];
const eventsOf = async (orderId: string) =>
  db.select().from(purchaseEvents).where(eq(purchaseEvents.orderId, orderId));

// ---------------------------------------------------------------------------------------

describe('payments.verify', () => {
  it('6 decimals: waits for 3 confirmations, then credits once and proves the wallet', async () => {
    const p = await newPlayer();
    const o = await order(p, 'USDC');
    expect(o.amountUnits).toBe('4990000');
    const hash = await pay(p, o);
    await submit(p, o, hash);

    expect(await verifier.verify(o.orderId)).toBe('pending');
    expect((await statusOf(o.orderId))?.status).toBe('confirming');
    await chain.mine(2);
    expect(await verifier.verify(o.orderId)).toBe('fulfilled');

    const row = await statusOf(o.orderId);
    expect(row?.status).toBe('fulfilled');
    expect(row?.paidAt).toBeInstanceOf(Date);
    expect(await ledger.balance(p.id)).toEqual({ purchased: 550n, earned: 0n, promo: 0n });
    const [wallet] = await db
      .select({ verification: wallets.verification, ref: wallets.verifiedRef })
      .from(wallets)
      .where(eq(wallets.playerId, p.id));
    expect(wallet).toEqual({ verification: 'onchain_verified', ref: hash });
    expect(
      await db.select().from(usedPaymentTxs).where(eq(usedPaymentTxs.orderId, o.orderId)),
    ).toHaveLength(1);

    // A repeated job changes nothing.
    expect(await verifier.verify(o.orderId)).toBe('skipped');
    const credits = await db
      .select()
      .from(gemTransactions)
      .where(eq(gemTransactions.playerId, p.id));
    expect(credits).toHaveLength(1);
    expect(credits[0]?.idempotencyKey).toBe(`order:${o.orderId}`);

    const polled = await request(api.app).get(`/v1/purchases/${o.orderId}`).set('Cookie', p.cookie);
    expect(PurchaseOrderView.parse(polled.body)).toMatchObject({
      status: 'fulfilled',
      gems: '550',
    });
  });

  it('18 decimals: an overpayment is fulfilled and the surplus recorded', async () => {
    const p = await newPlayer();
    const o = await order(p, 'USDm');
    expect(o.amountUnits).toBe('4990000000000000000');
    const hash = await pay(p, o, BigInt(o.amountUnits) + 10n ** 16n);
    await submit(p, o, hash);
    await chain.mine(3);
    expect(await verifier.verify(o.orderId)).toBe('fulfilled');
    const overpaid = (await eventsOf(o.orderId)).find((e) => e.type === 'overpaid');
    expect(overpaid?.data).toEqual({ surplusUnits: '10000000000000000' });
    expect((await ledger.balance(p.id)).purchased).toBe(550n);
  });

  it('an underpayment goes to review: never partial credit', async () => {
    const p = await newPlayer();
    const o = await order(p, 'USDC');
    const hash = await pay(p, o, BigInt(o.amountUnits) - 1n);
    await submit(p, o, hash);
    await chain.mine(3);
    expect(await verifier.verify(o.orderId)).toBe('review');
    const review = (await eventsOf(o.orderId)).find((e) => e.type === 'review');
    expect(review?.data).toMatchObject({ reason: 'underpaid', valueUnits: '4989999' });
    expect((await ledger.balance(p.id)).purchased).toBe(0n);
    // The transfer is claimed, so no other order can use it.
    expect(
      await db.select().from(usedPaymentTxs).where(eq(usedPaymentTxs.orderId, o.orderId)),
    ).toHaveLength(1);
  });

  it('a transfer from another wallet goes to review', async () => {
    const p = await newPlayer();
    const stranger = account();
    const o = await order(p, 'USDC');
    await chain.mint(usdc, stranger, BigInt(o.amountUnits));
    const hash = await chain.transfer(usdc, stranger, treasury, BigInt(o.amountUnits));
    await submit(p, o, hash);
    await chain.mine(3);
    expect(await verifier.verify(o.orderId)).toBe('review');
    expect((await eventsOf(o.orderId)).find((e) => e.type === 'review')?.data).toMatchObject({
      reason: 'payer_mismatch',
    });
  });

  it('a transfer that never reached the treasury fails', async () => {
    const p = await newPlayer();
    const o = await order(p, 'USDC');
    await chain.mint(usdc, p.address, BigInt(o.amountUnits));
    const hash = await chain.transfer(usdc, p.address, account(), BigInt(o.amountUnits));
    await submit(p, o, hash);
    await chain.mine(3);
    expect(await verifier.verify(o.orderId)).toBe('failed');
    expect((await statusOf(o.orderId))?.status).toBe('failed');
  });

  it('a payment mined after expiry goes to review', async () => {
    const p = await newPlayer();
    const o = await order(p, 'USDC');
    await db
      .update(purchaseOrders)
      .set({ expiresAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(purchaseOrders.id, o.orderId));
    const hash = await pay(p, o);
    await submit(p, o, hash);
    await chain.mine(3);
    expect(await verifier.verify(o.orderId)).toBe('review');
    expect((await eventsOf(o.orderId)).find((e) => e.type === 'review')?.data).toMatchObject({
      reason: 'late',
    });
  });

  it('a hash with no receipt waits, then goes to review after the timeout', async () => {
    const p = await newPlayer();
    const o = await order(p, 'USDC');
    await submit(p, o, `0x${randomBytes(32).toString('hex')}`);
    expect(await verifier.verify(o.orderId)).toBe('pending');
    await db
      .update(purchaseOrders)
      .set({ submittedAt: new Date(Date.now() - 31 * 60_000) })
      .where(eq(purchaseOrders.id, o.orderId));
    expect(await verifier.verify(o.orderId)).toBe('review');
    expect((await eventsOf(o.orderId)).find((e) => e.type === 'review')?.data).toMatchObject({
      reason: 'receipt_not_found',
    });
  });

  it('one transfer never pays two orders (used_payment_txs)', async () => {
    const p = await newPlayer();
    const a = await order(p, 'USDC');
    const b = await order(p, 'USDC');
    const hash = await pay(p, a);
    await submit(p, a, hash);
    await chain.mine(3);
    expect(await verifier.verify(a.orderId)).toBe('fulfilled');
    // Support detaches the hash from A by mistake and B claims it.
    await db.update(purchaseOrders).set({ txHash: null }).where(eq(purchaseOrders.id, a.orderId));
    await db
      .update(purchaseOrders)
      .set({ txHash: hash, status: 'submitted', submittedAt: new Date() })
      .where(eq(purchaseOrders.id, b.orderId));
    expect(await verifier.verify(b.orderId)).toBe('review');
    expect((await eventsOf(b.orderId)).find((e) => e.type === 'review')?.data).toMatchObject({
      reason: 'tx_already_used',
    });
    expect((await ledger.balance(p.id)).purchased).toBe(550n);
  });
});

describe('pass orders (M6-1)', () => {
  it('a confirmed pass payment applies the period and opens the plan', async () => {
    await seedPlans(db);
    const [version] = await db
      .insert(planVersions)
      .values({
        planId: 'champion',
        version: `t${tag}`,
        priceMinor: 600n,
        currency: 'USD',
        periodDays: 30,
        activeFrom: new Date(Date.now() - 1000),
      })
      .returning({ id: planVersions.id });
    await db.execute(sql`
      insert into plan_features (plan_version_id, feature_key, value)
      select ${version?.id}, f.feature_key, f.value from plan_features f
      join plan_versions pv on pv.id = f.plan_version_id
      where pv.plan_id = 'champion' and pv.version = 'v1'`);
    const p = await newPlayer();
    // Cache Explorer entitlements first: fulfilment must drop them.
    const before = await request(api.app).get('/v1/me/entitlements').set('Cookie', p.cookie);
    expect(before.body).toMatchObject({ plan: 'explorer' });

    const res = await post(p, '/v1/subscriptions/checkout', {
      planVersionId: version?.id,
      tokenSymbol: 'USDC',
    }).set('Idempotency-Key', randomUUID());
    expect(res.status).toBe(201);
    const { order: o } = SubscriptionCheckoutResponse.parse(res.body);
    expect(o.amountUnits).toBe('6000000');
    const hash = await pay(p, o);
    await submit(p, o, hash);
    await chain.mine(3);
    expect(await verifier.verify(o.orderId)).toBe('fulfilled');

    const fulfilled = (await eventsOf(o.orderId)).find((e) => e.type === 'fulfilled');
    expect(fulfilled?.data).toMatchObject({ effect: 'new' });
    const after = await request(api.app).get('/v1/me/entitlements').set('Cookie', p.cookie);
    expect(after.body).toMatchObject({ plan: 'champion' });
    // No gems for a pass.
    expect((await ledger.balance(p.id)).purchased).toBe(0n);
    expect(await verifier.verify(o.orderId)).toBe('skipped');
  });
});

describe('payments.reconcile', () => {
  it('attaches an unsubmitted transfer, queues strays for support and expires unpaid orders', async () => {
    // Paid but never submitted (the app died after sending).
    const quiet = await newPlayer();
    const lost = await order(quiet, 'USDm');
    const lostHash = await pay(quiet, lost);

    // Two identical open orders: a transfer fits both.
    const twin = await newPlayer();
    const t1 = await order(twin, 'USDC');
    const t2 = await order(twin, 'USDC');
    const twinHash = await pay(twin, t1);

    // Nobody's order.
    const stray = account();
    await chain.mint(usdc, stray, 123n);
    const strayHash = await chain.transfer(usdc, stray, treasury, 123n);

    // Unpaid and past expiry.
    const idle = await newPlayer();
    const old = await order(idle, 'USDC');
    await db
      .update(purchaseOrders)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(purchaseOrders.id, old.orderId));

    await chain.mine(3);
    const result = await verifier.reconcile();
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(result.matched).toBeGreaterThanOrEqual(1);

    const attached = await statusOf(lost.orderId);
    expect(attached).toMatchObject({ status: 'fulfilled', txHash: lostHash });
    expect((await ledger.balance(quiet.id)).purchased).toBe(550n);
    expect((await eventsOf(lost.orderId)).map((e) => e.type)).toContain('submitted');

    const queue = await db.select().from(unmatchedPayments);
    expect(queue.find((u) => u.txHash === twinHash)).toMatchObject({
      reason: 'ambiguous',
      status: 'open',
    });
    expect([...(queue.find((u) => u.txHash === twinHash)?.candidateOrderIds ?? [])].sort()).toEqual(
      [t1.orderId, t2.orderId].sort(),
    );
    expect(queue.find((u) => u.txHash === strayHash)).toMatchObject({
      reason: 'no_order',
      valueUnits: 123n,
    });
    expect((await statusOf(t1.orderId))?.status).toBe('created');
    expect((await statusOf(old.orderId))?.status).toBe('expired');

    // A second run scans nothing new and changes nothing.
    const again = await verifier.reconcile();
    expect(again.matched).toBe(0);
    expect((await db.select().from(unmatchedPayments)).length).toBe(queue.length);

    // The player submits the ambiguous transfer for order 1: it is fulfilled, and the
    // support queue entry is resolved.
    await submit(twin, t1, twinHash);
    expect(await verifier.verify(t1.orderId)).toBe('fulfilled');
    const [resolved] = await db
      .select({ status: unmatchedPayments.status })
      .from(unmatchedPayments)
      .where(and(eq(unmatchedPayments.txHash, twinHash)));
    expect(resolved?.status).toBe('resolved');
  });
});
