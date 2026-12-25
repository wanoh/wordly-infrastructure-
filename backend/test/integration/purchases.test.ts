import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  ErrorEnvelope,
  GemProductsResponse,
  PaymentOptionsResponse,
  PurchaseOrderView,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiServer, type ApiServer } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  gemProducts,
  players,
  purchaseEvents,
  purchaseOrders,
  wallets,
} from '../../src/db/schema/index.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import type { TokenReader } from '../../src/infra/chain.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
const TREASURY = '0x7777777777777777777777777777777777777777';
const USDM = {
  symbol: 'USDm',
  address: '0xde9e4c3ce781b4ba68120d6261cbad65ce0ab00b',
  decimals: 18,
};
const USDC = { symbol: 'USDC', address: '0x01c5c0122039549ad1493b8220cabedd739bc44e', decimals: 6 };
const USDT = { symbol: 'USD₮', address: '0xd077a400968890eacc75cdc901f0356c943e4fdb', decimals: 6 };
const TOKENS = [USDM, USDC, USDT];
const DEEPLINK = 'https://link.minipay.xyz/add_cash?tokens=USDM,USDC,USDT';

const baseEnv = {
  DATABASE_URL: inject('databaseUrl'),
  REDIS_URL: inject('redisUrl'),
  TREASURY_ADDRESS: TREASURY,
  CHAIN_RPC_URL: 'https://rpc.invalid',
  PAYMENT_TOKENS_JSON: JSON.stringify({ '11142220': TOKENS }),
  MINIPAY_ADD_CASH_DEEPLINK: DEEPLINK,
};
const config = loadConfig(testEnv(baseEnv));
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const matchTimers = {
  scheduleStart: () => Promise.resolve(),
  scheduleDeadline: () => Promise.resolve(),
  scheduleGrace: () => Promise.resolve(),
};

/** The chain as the contracts report it; `down` simulates an RPC outage. */
const chain = { down: false, meta: new Map(TOKENS.map((t) => [t.address, t])) };
const tokenReader: TokenReader = {
  tokenMetadata: (address) => {
    const m = chain.meta.get(address);
    if (chain.down || m === undefined) return Promise.reject(new Error('rpc down'));
    return Promise.resolve({ symbol: m.symbol, decimals: m.decimals });
  },
};
const enqueued: string[] = [];
let clock = new Date();
const servers: ApiServer[] = [];

function server(
  over: { tokenReader?: TokenReader; env?: Record<string, string | undefined> } = {},
) {
  const s = createApiServer({
    config: over.env === undefined ? config : loadConfig(testEnv({ ...baseEnv, ...over.env })),
    logger: pino({ level: 'silent' }),
    db,
    redis,
    wordSets: new WordSets(db),
    readiness: {},
    rateLimiter: noLimits,
    matchTimers,
    tokenReader: over.tokenReader ?? tokenReader,
    paymentVerifications: {
      enqueue: (orderId) => {
        enqueued.push(orderId);
        return Promise.resolve();
      },
    },
    now: () => clock,
  });
  servers.push(s);
  return s;
}
const api = server();
const { app } = api;

const tag = randomBytes(3).toString('hex');
const packs: Record<string, string> = {};

beforeAll(async () => {
  await redis.connect();
  const rows = await db
    .insert(gemProducts)
    .values([
      { sku: `t${tag}.small`, gems: 100n, bonusGems: 0n, priceMinor: 99, sort: 1 },
      { sku: `t${tag}.big`, gems: 1000n, bonusGems: 200n, priceMinor: 999, sort: 2 },
      { sku: `t${tag}.retired`, gems: 50n, priceMinor: 49, active: false },
    ])
    .returning({ id: gemProducts.id, sku: gemProducts.sku });
  for (const r of rows) packs[r.sku.split('.')[1] ?? ''] = r.id;
});
afterAll(async () => {
  await Promise.allSettled(servers.map((s) => s.close()));
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  id: string;
  address: string;
  cookie: string;
  csrf: string;
}

async function newPlayer(): Promise<Player> {
  const address = `0x${randomBytes(20).toString('hex')}`;
  const res = await request(app)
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

const getAs = (a: typeof app, p: Player, path: string) =>
  request(a).get(path).set('Cookie', p.cookie);
const postAs = (a: typeof app, p: Player, path: string, body: object) =>
  request(a)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf)
    .send(body);
const create = (p: Player, body: object, key: string = randomUUID(), a = app) =>
  postAs(a, p, '/v1/purchases', body).set('Idempotency-Key', key);
const order = (p: Player, productId = packs['small'], tokenSymbol = 'USDm') =>
  create(p, { kind: 'gem_pack', productId, tokenSymbol });
const submit = (p: Player, orderId: string, txHash: string) =>
  postAs(app, p, `/v1/purchases/${orderId}/submit`, { txHash });
const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error.code;
const txHash = () => `0x${randomBytes(32).toString('hex')}`;

// ---------------------------------------------------------------------------------------

describe('GET /v1/payments/options', () => {
  it('lists the verified tokens in config order with the treasury and deeplink', async () => {
    const p = await newPlayer();
    const res = await getAs(app, p, '/v1/payments/options');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(PaymentOptionsResponse.parse(res.body)).toEqual({
      chainId: 11142220,
      tokens: TOKENS,
      treasury: TREASURY,
      confirmations: 3,
      addCashDeeplink: DEEPLINK,
    });
    expect(api.paymentTokens.state).toBe('verified');
  });

  it('offers nothing to the web channel yet', async () => {
    const p = await newPlayer();
    const res = await getAs(app, p, '/v1/payments/options?channel=web');
    expect(PaymentOptionsResponse.parse(res.body)).toMatchObject({
      tokens: [],
      treasury: null,
      addCashDeeplink: null,
    });
  });

  it('requires a session', async () => {
    expect((await request(app).get('/v1/payments/options')).status).toBe(401);
  });
});

describe('GET /v1/shop/gem-products', () => {
  it('lists active packs by sort with decimal-string gems', async () => {
    const p = await newPlayer();
    const res = await getAs(app, p, '/v1/shop/gem-products');
    expect(res.status).toBe(200);
    const mine = GemProductsResponse.parse(res.body).products.filter((x) =>
      x.sku.startsWith(`t${tag}.`),
    );
    expect(mine).toEqual([
      {
        id: packs['small'],
        sku: `t${tag}.small`,
        gems: '100',
        bonusGems: '0',
        priceMinor: 99,
        currency: 'USD',
      },
      {
        id: packs['big'],
        sku: `t${tag}.big`,
        gems: '1000',
        bonusGems: '200',
        priceMinor: 999,
        currency: 'USD',
      },
    ]);
  });
});

describe('POST /v1/purchases', () => {
  it('quotes amount_units from the token decimals, to the treasury, from the wallet', async () => {
    const p = await newPlayer();
    clock = new Date();
    const res = await order(p, packs['big'], 'USDm');
    expect(res.status).toBe(201);
    const view = PurchaseOrderView.parse(res.body);
    expect(view).toMatchObject({
      kind: 'gem_pack',
      status: 'created',
      chainId: 11142220,
      token: USDM,
      to: TREASURY,
      amountUnits: '9990000000000000000',
      priceMinor: 999,
      currency: 'USD',
      payer: p.address,
      gems: '1200',
      txHash: null,
    });
    expect(new Date(view.expiresAt).getTime() - clock.getTime()).toBe(900_000);

    const six = PurchaseOrderView.parse((await order(p, packs['small'], 'USD₮')).body);
    expect(six.token).toEqual(USDT);
    expect(six.amountUnits).toBe('990000');

    const events = await db
      .select({ type: purchaseEvents.type })
      .from(purchaseEvents)
      .where(eq(purchaseEvents.orderId, view.orderId));
    expect(events).toEqual([{ type: 'created' }]);
  });

  it('is idempotent per key and refuses a reused key with another body', async () => {
    const p = await newPlayer();
    const key = randomUUID();
    const body = { kind: 'gem_pack', productId: packs['small'], tokenSymbol: 'USDC' };
    const [a, b] = await Promise.all([create(p, body, key), create(p, body, key)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(PurchaseOrderView.parse(a.body).orderId).toBe(PurchaseOrderView.parse(b.body).orderId);
    const rows = await db.select().from(purchaseOrders).where(eq(purchaseOrders.playerId, p.id));
    expect(rows).toHaveLength(1);

    const other = await create(p, { ...body, tokenSymbol: 'USDm' }, key);
    expect(other.status).toBe(409);
    expect(errorOf(other)).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('rejects unknown tokens, retired packs, bad bodies and a missing key', async () => {
    const p = await newPlayer();
    const token = await order(p, packs['small'], 'cUSD');
    expect(token.status).toBe(400);
    expect(errorOf(token)).toBe('VALIDATION_FAILED');
    expect((await order(p, packs['retired'])).status).toBe(404);
    expect((await order(p, randomUUID())).status).toBe(404);
    const sub = await create(p, {
      kind: 'subscription',
      planVersionId: randomUUID(),
      tokenSymbol: 'USDm',
    });
    expect(sub.status).toBe(400);
    const extra = await create(p, {
      kind: 'gem_pack',
      productId: packs['small'],
      tokenSymbol: 'USDm',
      payer: '0x0000000000000000000000000000000000000001',
    });
    expect(extra.status).toBe(400);
    const noKey = await postAs(app, p, '/v1/purchases', {
      kind: 'gem_pack',
      productId: packs['small'],
      tokenSymbol: 'USDm',
    });
    expect(noKey.status).toBe(400);
  });

  it('needs a linked MiniPay wallet and prefers an on-chain verified one', async () => {
    const p = await newPlayer();
    await db.update(wallets).set({ unlinkedAt: new Date() }).where(eq(wallets.playerId, p.id));
    const none = await order(p);
    expect(none.status).toBe(403);
    expect(errorOf(none)).toBe('FORBIDDEN');

    const proven = `0x${randomBytes(20).toString('hex')}`;
    await db.insert(wallets).values([
      {
        playerId: p.id,
        chainId: 11142220,
        address: proven,
        walletType: 'minipay_eoa',
        verification: 'onchain_verified',
        verifiedAt: new Date(),
        linkedAt: new Date(Date.now() - 60_000),
      },
      {
        playerId: p.id,
        chainId: 11142220,
        address: `0x${randomBytes(20).toString('hex')}`,
        walletType: 'minipay_eoa',
        verification: 'asserted',
      },
    ]);
    const res = await order(p);
    expect(PurchaseOrderView.parse(res.body).payer).toBe(proven);
  });

  it('answers CHAIN_UNAVAILABLE while the tokens cannot be verified', async () => {
    chain.down = true;
    try {
      const outage = server();
      const p = await newPlayer();
      const res = await create(
        p,
        { kind: 'gem_pack', productId: packs['small'], tokenSymbol: 'USDm' },
        randomUUID(),
        outage.app,
      );
      expect(res.status).toBe(503);
      expect(errorOf(res)).toBe('CHAIN_UNAVAILABLE');
      const options = PaymentOptionsResponse.parse(
        (await getAs(outage.app, p, '/v1/payments/options')).body,
      );
      expect(options.tokens).toEqual([]);
      expect(options.treasury).toBeNull();
      expect(outage.paymentTokens.state).toBe('unverified');
    } finally {
      chain.down = false;
    }
  });

  it('never offers tokens whose config disagrees with the chain', async () => {
    const wrong: TokenReader = {
      tokenMetadata: (address) =>
        Promise.resolve({ symbol: address === USDC.address ? 'USDC' : 'X', decimals: 18 }),
    };
    const bad = server({ tokenReader: wrong });
    expect(await bad.paymentTokens.verify()).toBe('mismatch');
    const p = await newPlayer();
    const res = await create(
      p,
      { kind: 'gem_pack', productId: packs['small'], tokenSymbol: 'USDC' },
      randomUUID(),
      bad.app,
    );
    expect(errorOf(res)).toBe('CHAIN_UNAVAILABLE');
  });

  it('is off without a treasury', async () => {
    const off = server({ env: { TREASURY_ADDRESS: undefined } });
    expect(off.paymentTokens.state).toBe('disabled');
    const p = await newPlayer();
    const res = await create(
      p,
      { kind: 'gem_pack', productId: packs['small'], tokenSymbol: 'USDm' },
      randomUUID(),
      off.app,
    );
    expect(errorOf(res)).toBe('CHAIN_UNAVAILABLE');
  });
});

describe('POST /v1/purchases/:id/submit and GET /v1/purchases/:id', () => {
  it('records the hash, queues verification and is idempotent', async () => {
    const p = await newPlayer();
    clock = new Date();
    const created = PurchaseOrderView.parse((await order(p)).body);
    const hash = txHash();
    const res = await submit(p, created.orderId, hash.toUpperCase().replace('0X', '0x'));
    expect(res.status).toBe(200);
    expect(PurchaseOrderView.parse(res.body)).toMatchObject({ status: 'submitted', txHash: hash });
    expect(enqueued).toContain(created.orderId);

    const again = await submit(p, created.orderId, hash);
    expect(again.status).toBe(200);
    expect(PurchaseOrderView.parse(again.body).status).toBe('submitted');

    const other = await submit(p, created.orderId, txHash());
    expect(other.status).toBe(409);
    expect(errorOf(other)).toBe('CONFLICT');

    const polled = await getAs(app, p, `/v1/purchases/${created.orderId}`);
    expect(polled.status).toBe(200);
    expect(polled.headers['cache-control']).toBe('private, no-store');
    expect(PurchaseOrderView.parse(polled.body)).toMatchObject({
      orderId: created.orderId,
      status: 'submitted',
      txHash: hash,
    });
    const events = await db
      .select({ type: purchaseEvents.type })
      .from(purchaseEvents)
      .where(eq(purchaseEvents.orderId, created.orderId));
    expect(events.map((e) => e.type).sort()).toEqual(['created', 'submitted']);
  });

  it('refuses a hash already used by another order', async () => {
    const p = await newPlayer();
    const a = PurchaseOrderView.parse((await order(p)).body);
    const b = PurchaseOrderView.parse((await order(p)).body);
    const hash = txHash();
    expect((await submit(p, a.orderId, hash)).status).toBe(200);
    const res = await submit(p, b.orderId, hash);
    expect(res.status).toBe(409);
    expect(errorOf(res)).toBe('TX_ALREADY_USED');
  });

  it('hides other players’ orders', async () => {
    const owner = await newPlayer();
    const stranger = await newPlayer();
    const o = PurchaseOrderView.parse((await order(owner)).body);
    expect((await getAs(app, stranger, `/v1/purchases/${o.orderId}`)).status).toBe(404);
    expect((await submit(stranger, o.orderId, txHash())).status).toBe(404);
    expect((await getAs(app, owner, '/v1/purchases/not-a-uuid')).status).toBe(404);
  });

  it('reads an unpaid order as expired after its window, yet still takes a late hash', async () => {
    const p = await newPlayer();
    clock = new Date();
    const o = PurchaseOrderView.parse((await order(p)).body);
    clock = new Date(clock.getTime() + 901_000);
    try {
      const polled = PurchaseOrderView.parse(
        (await getAs(app, p, `/v1/purchases/${o.orderId}`)).body,
      );
      expect(polled.status).toBe('expired');
      const late = await submit(p, o.orderId, txHash());
      expect(late.status).toBe(200);
      expect(PurchaseOrderView.parse(late.body).status).toBe('submitted');
      const [event] = await db
        .select({ data: purchaseEvents.data })
        .from(purchaseEvents)
        .where(and(eq(purchaseEvents.type, 'submitted'), eq(purchaseEvents.orderId, o.orderId)));
      expect(event?.data).toMatchObject({ late: true });
    } finally {
      clock = new Date();
    }
  });
});
