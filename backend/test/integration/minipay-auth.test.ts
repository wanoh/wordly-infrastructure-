import { randomBytes } from 'node:crypto';
import { walletProofAbi } from '@wordplay/contracts';
import { AuthSessionResponse, ErrorEnvelope, ProofChallengeResponse } from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import { encodeEventTopics, keccak256, toHex, type Hex } from 'viem';
import {
  auditLogs,
  authIdentities,
  devices,
  playerProfiles,
  players,
  sessions,
  walletChallenges,
  wallets,
} from '../../src/db/schema/index.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { hashDeviceCredential } from '../../src/modules/identity/credentials.ts';
import type { ReceiptReader } from '../../src/infra/chain.ts';
import type { ProofReceipt } from '../../src/modules/identity/wallet-proof.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
const PROOF_CONTRACT = `0x${'ab'.repeat(20)}`;
const env = { DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') };
const config = loadConfig(
  testEnv({
    ...env,
    WALLET_PROOF_ADDRESS: PROOF_CONTRACT,
    // Never called: tests inject a fake chain reader.
    CHAIN_RPC_URL: 'http://127.0.0.1:9',
  }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const logger = pino({ level: 'silent' });
const readiness = {};

let clock = new Date('2026-12-07T12:00:00Z');
const now = () => clock;
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};

/** Fake chain: receipts by tx hash, a movable head, and an outage switch. */
const receipts = new Map<string, ProofReceipt>();
let head = 1_000n;
let chainDown = false;
const fakeChain: ReceiptReader = {
  receipt: (hash) =>
    chainDown
      ? Promise.reject(new Error('rpc down'))
      : Promise.resolve(receipts.get(hash.toLowerCase()) ?? null),
  blockNumber: () => (chainDown ? Promise.reject(new Error('rpc down')) : Promise.resolve(head)),
};

const app = createApiApp({
  config,
  logger,
  db,
  redis,
  readiness,
  wordSets: new WordSets(db),
  now,
  rateLimiter: noLimits,
  chain: fakeChain,
});

beforeAll(async () => {
  await redis.connect();
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});
beforeEach(() => {
  clock = new Date('2026-12-07T12:00:00Z');
  receipts.clear();
  head = 1_000n;
  chainDown = false;
});

const newAddress = () => `0x${randomBytes(20).toString('hex')}`;
const setCookies = (res: { headers: Record<string, unknown> }) =>
  ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []);
const cookieValue = (res: { headers: Record<string, unknown> }, name: string) => {
  const raw = setCookies(res).find((c) => c.startsWith(`${name}=`));
  return raw?.slice(name.length + 1).split(';')[0];
};
const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error;

function signIn(
  address: string,
  options: { device?: string; chainId?: number; target?: typeof app } = {},
) {
  const req = request(options.target ?? app)
    .post('/v1/auth/minipay/session')
    .set('Origin', ORIGIN);
  if (options.device !== undefined) req.set('Cookie', `wp_device=${options.device}`);
  return req.send({ address, chainId: options.chainId ?? 11142220 });
}

async function newPlayer(address = newAddress()) {
  const res = await signIn(address);
  expect(res.status).toBe(200);
  const device = cookieValue(res, 'wp_device');
  if (device === undefined) throw new Error('no device cookie');
  return { address, device, body: AuthSessionResponse.parse(res.body), res };
}

describe('POST /v1/auth/minipay/session', () => {
  it('new address → player, profile stub, asserted wallet + device, identity, session', async () => {
    const address = newAddress();
    const { device, body, res } = await newPlayer(address);

    expect(body.isNewPlayer).toBe(true);
    expect(body.player.handle).toMatch(/^p[0-9a-z]{10}$/);
    expect(body.player.nickname).toBeNull();
    expect(body.session.channel).toBe('minipay');
    expect(res.headers['cache-control']).toBe('no-store');

    const deviceCookie = setCookies(res).find((c) => c.startsWith('wp_device='));
    expect(deviceCookie).toMatch(/HttpOnly/);
    expect(deviceCookie).toMatch(/Secure/);
    expect(deviceCookie).toMatch(/SameSite=Lax/);
    expect(deviceCookie).toMatch(/Max-Age=34560000/); // 400 days
    expect(cookieValue(res, 'wp_session')).toBeDefined();
    expect(cookieValue(res, 'wp_csrf')).toBe(body.session.csrfToken);

    const [wallet] = await db.select().from(wallets).where(eq(wallets.address, address));
    expect(wallet).toMatchObject({
      chainId: 11142220,
      walletType: 'minipay_eoa',
      verification: 'asserted',
    });
    if (!wallet) throw new Error('unreachable');
    const [player] = await db.select().from(players).where(eq(players.id, wallet.playerId));
    expect(player?.publicHandle).toBe(body.player.handle);
    const [profile] = await db
      .select()
      .from(playerProfiles)
      .where(eq(playerProfiles.playerId, wallet.playerId));
    expect(profile?.visibility).toBe('private');
    const [identity] = await db
      .select()
      .from(authIdentities)
      .where(eq(authIdentities.playerId, wallet.playerId));
    expect(identity).toMatchObject({ provider: 'minipay', providerSubject: `11142220:${address}` });
    const [deviceRow] = await db.select().from(devices).where(eq(devices.walletId, wallet.id));
    expect(deviceRow?.trust).toBe('asserted');
    expect(
      deviceRow?.credentialHash.equals(hashDeviceCredential(config.DEVICE_CRED_PEPPER, device)),
    ).toBe(true);
    const [sessionRow] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.playerId, wallet.playerId));
    expect(sessionRow?.deviceId).toBe(deviceRow?.id);

    // The new session works.
    const me = await request(app)
      .get('/v1/auth/session')
      .set('Cookie', `wp_session=${cookieValue(res, 'wp_session') ?? ''}`);
    expect(me.status).toBe(200);
  });

  it('known address + its device credential → session, same player, no new device cookie', async () => {
    const first = await newPlayer();
    clock = new Date(clock.getTime() + 60_000);
    const res = await signIn(first.address, { device: first.device });
    expect(res.status).toBe(200);
    const body = AuthSessionResponse.parse(res.body);
    expect(body.isNewPlayer).toBe(false);
    expect(body.player.handle).toBe(first.body.player.handle);
    expect(cookieValue(res, 'wp_device')).toBeUndefined();
    expect(cookieValue(res, 'wp_session')).toBeDefined();
  });

  it('address case does not matter', async () => {
    const first = await newPlayer();
    const res = await signIn(first.address.toUpperCase().replace('0X', '0x'), {
      device: first.device,
    });
    expect(res.status).toBe(200);
    expect(AuthSessionResponse.parse(res.body).player.handle).toBe(first.body.player.handle);
  });

  it('known address on a new device (no credential) → 409 PROOF_REQUIRED, no session', async () => {
    const { address } = await newPlayer();
    const res = await signIn(address);
    expect(res.status).toBe(409);
    expect(errorOf(res)).toMatchObject({
      code: 'PROOF_REQUIRED',
      details: { challengeEndpoint: '/v1/auth/minipay/proof/challenge' },
    });
    expect(cookieValue(res, 'wp_session')).toBeUndefined();
  });

  it("another wallet's device credential, a garbage one, or a revoked one → PROOF_REQUIRED", async () => {
    const victim = await newPlayer();
    const attacker = await newPlayer();
    for (const device of [attacker.device, 'garbage', randomBytes(32).toString('base64url')]) {
      const res = await signIn(victim.address, { device });
      expect(res.status, device).toBe(409);
    }
    await db
      .update(devices)
      .set({ revokedAt: clock, revokeReason: 'test' })
      .where(
        eq(devices.credentialHash, hashDeviceCredential(config.DEVICE_CRED_PEPPER, victim.device)),
      );
    expect((await signIn(victim.address, { device: victim.device })).status).toBe(409);
  });

  it('suspended player with a valid device → 403, no session', async () => {
    const { address, device } = await newPlayer();
    const [wallet] = await db.select().from(wallets).where(eq(wallets.address, address));
    await db
      .update(players)
      .set({ status: 'suspended' })
      .where(eq(players.id, wallet?.playerId ?? ''));
    const res = await signIn(address, { device });
    expect(res.status).toBe(403);
    expect(cookieValue(res, 'wp_session')).toBeUndefined();
  });

  it('wrong chain → 400 with the expected chain; malformed body → 400', async () => {
    const wrongChain = await signIn(newAddress(), { chainId: 42220 });
    expect(wrongChain.status).toBe(400);
    expect(errorOf(wrongChain).details).toEqual({ expectedChainId: 11142220 });

    const bad = await request(app)
      .post('/v1/auth/minipay/session')
      .set('Origin', ORIGIN)
      .send({ address: 'not-an-address', chainId: 11142220 });
    expect(bad.status).toBe(400);
    expect(errorOf(bad).code).toBe('VALIDATION_FAILED');
  });

  it('missing Origin → 403 before anything is created', async () => {
    const address = newAddress();
    const res = await request(app)
      .post('/v1/auth/minipay/session')
      .send({ address, chainId: 11142220 });
    expect(res.status).toBe(403);
    expect(await db.select().from(wallets).where(eq(wallets.address, address))).toHaveLength(0);
  });

  it('concurrent first sign-ins for one address create exactly one player', async () => {
    const address = newAddress();
    const results = await Promise.all(Array.from({ length: 8 }, () => signIn(address)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(7);
    expect(await db.select().from(wallets).where(eq(wallets.address, address))).toHaveLength(1);
  });
});

describe('rate limits (Redis)', () => {
  const limited = createApiApp({
    config,
    logger,
    db,
    redis,
    readiness,
    wordSets: new WordSets(db),
    now,
  });

  beforeEach(async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  it('5 attempts per address per minute, then 429 with Retry-After', async () => {
    const address = newAddress();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await signIn(address, { target: limited })).status);
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);
  });

  it('10 attempts per IP per minute across addresses, then 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await signIn(newAddress(), { target: limited })).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    const last = await signIn(newAddress(), { target: limited });
    expect(last.status).toBe(429);
    expect(errorOf(last).code).toBe('RATE_LIMITED');
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('wallet proof challenge', () => {
  const challenge = (address: string, purpose = 'device_proof', target = app) =>
    request(target)
      .post('/v1/auth/minipay/proof/challenge')
      .set('Origin', ORIGIN)
      .send({
        address,
        chainId: 11142220,
        purpose,
        ...(purpose === 'link_wallet' && { linkCode: 'abc' }),
      });

  it('issues a 32-byte challenge bound to a fresh device cookie; stores only its hash', async () => {
    const address = newAddress();
    const res = await challenge(address.toUpperCase().replace('0X', '0x'));
    expect(res.status).toBe(200);
    const body = ProofChallengeResponse.parse(res.body);
    expect(body.challenge).toMatch(/^0x[0-9a-f]{64}$/);
    expect(body.contract).toBe(PROOF_CONTRACT);
    expect(body.chainId).toBe(11142220);
    expect(body.expiresAt).toBe(new Date(clock.getTime() + 600_000).toISOString());

    const device = cookieValue(res, 'wp_device');
    if (device === undefined) throw new Error('no device cookie');
    const [row] = await db
      .select()
      .from(walletChallenges)
      .where(eq(walletChallenges.id, body.challengeId));
    expect(row?.address).toBe(address);
    expect(row?.purpose).toBe('device_proof');
    expect(`0x${row?.challenge.toString('hex') ?? ''}`).toBe(body.challenge);
    expect(
      row?.deviceCredentialHash.equals(hashDeviceCredential(config.DEVICE_CRED_PEPPER, device)),
    ).toBe(true);
  });

  it('503 CHAIN_UNAVAILABLE while WalletProof is not configured', async () => {
    const noProof = createApiApp({
      config: loadConfig(testEnv(env)),
      logger,
      db,
      redis,
      wordSets: new WordSets(db),
      readiness,
      rateLimiter: noLimits,
    });
    const res = await challenge(newAddress(), 'device_proof', noProof);
    expect(res.status).toBe(503);
    expect(errorOf(res).code).toBe('CHAIN_UNAVAILABLE');
  });

  it('link_wallet is refused until web linking exists (M8)', async () => {
    expect((await challenge(newAddress(), 'link_wallet')).status).toBe(400);
  });

  async function issued() {
    const res = await challenge(newAddress());
    const body = ProofChallengeResponse.parse(res.body);
    return { id: body.challengeId, device: cookieValue(res, 'wp_device') ?? '' };
  }

  const status = (id: string, device?: string) => {
    const req = request(app).get(`/v1/auth/minipay/proof/${id}`);
    if (device !== undefined) req.set('Cookie', `wp_device=${device}`);
    return req;
  };

  it('status: pending for the requesting browser, 404 for anyone else, failed once expired', async () => {
    const { id, device } = await issued();
    expect((await status(id, device)).body).toEqual({ status: 'pending' });
    expect((await status(id)).status).toBe(404);
    expect((await status(id, randomBytes(32).toString('base64url'))).status).toBe(404);
    expect((await status('not-a-uuid', device)).status).toBe(404);
    clock = new Date(clock.getTime() + 600_000);
    expect((await status(id, device)).body).toEqual({ status: 'failed', reason: 'expired' });
  });

  it('status: confirmed once consumed', async () => {
    const { id, device } = await issued();
    await db
      .update(walletChallenges)
      .set({ consumedAt: clock })
      .where(and(eq(walletChallenges.id, id)));
    expect((await status(id, device)).body).toEqual({ status: 'confirmed' });
  });

  const complete = (target: typeof app, id: string, device: string | undefined, txHash: string) => {
    const req = request(target).post('/v1/auth/minipay/proof/complete').set('Origin', ORIGIN);
    if (device !== undefined) req.set('Cookie', `wp_device=${device}`);
    return req.send({ challengeId: id, txHash });
  };
  const txHash = () => `0x${randomBytes(32).toString('hex').toUpperCase()}`;

  it('complete: 503 where WalletProof is not configured', async () => {
    const noProof = createApiApp({
      config: loadConfig(testEnv(env)),
      logger,
      db,
      redis,
      wordSets: new WordSets(db),
      readiness,
      now,
      rateLimiter: noLimits,
    });
    const { id, device } = await issued();
    const res = await complete(noProof, id, device, txHash());
    expect(res.status).toBe(503);
    expect(errorOf(res).code).toBe('CHAIN_UNAVAILABLE');
  });

  it("complete: someone else's challenge → 404; expired → 409", async () => {
    const { id, device } = await issued();
    expect((await complete(app, id, undefined, txHash())).status).toBe(404);
    clock = new Date(clock.getTime() + 600_001);
    const expired = await complete(app, id, device, txHash());
    expect(expired.status).toBe(409);
    expect(errorOf(expired).code).toBe('CONFLICT');
  });
});

describe('wallet proof verification (M3-0, Backend PRD §6.2/§6.4)', () => {
  async function requestChallenge(address: string) {
    const res = await request(app)
      .post('/v1/auth/minipay/proof/challenge')
      .set('Origin', ORIGIN)
      .send({ address, chainId: 11142220, purpose: 'device_proof' });
    expect(res.status).toBe(200);
    const body = ProofChallengeResponse.parse(res.body);
    return {
      id: body.challengeId,
      challenge: body.challenge,
      device: cookieValue(res, 'wp_device') ?? '',
    };
  }

  const newTx = (): Hex => `0x${randomBytes(32).toString('hex')}`;

  /** Puts a `prove` receipt on the fake chain, `depth` blocks deep. */
  function mine(
    hash: Hex,
    proof: { account: string; challenge: Hex },
    over: Partial<ProofReceipt> & { depth?: number } = {},
  ) {
    const { depth = 3, ...rest } = over;
    receipts.set(hash, {
      status: 'success',
      to: PROOF_CONTRACT as Hex,
      blockNumber: head - BigInt(depth) + 1n,
      logs: [
        {
          address: PROOF_CONTRACT as Hex,
          topics: encodeEventTopics({
            abi: walletProofAbi,
            eventName: 'Proved',
            args: { account: proof.account as Hex, challenge: proof.challenge },
          }) as Hex[],
          data: '0x',
        },
      ],
      ...rest,
    });
  }

  const complete = (id: string, device: string, hash: string) =>
    request(app)
      .post('/v1/auth/minipay/proof/complete')
      .set('Origin', ORIGIN)
      .set('Cookie', `wp_device=${device}`)
      .send({ challengeId: id, txHash: hash });
  const status = async (id: string, device: string) =>
    (await request(app).get(`/v1/auth/minipay/proof/${id}`).set('Cookie', `wp_device=${device}`))
      .body as unknown;

  it('known wallet on a new device: proof → verified device, session, squatter devices revoked', async () => {
    const first = await newPlayer();
    const firstSession = cookieValue(first.res, 'wp_session') ?? '';

    const signInB = await signIn(first.address);
    expect(signInB.status).toBe(409);
    const c = await requestChallenge(first.address);
    const hash = newTx();
    mine(hash, { account: first.address, challenge: c.challenge });

    const res = await complete(c.id, c.device, hash.toUpperCase().replace('0X', '0x'));
    expect(res.status).toBe(202);
    expect(await status(c.id, c.device)).toEqual({ status: 'confirmed' });

    const session = await signIn(first.address, { device: c.device });
    expect(session.status).toBe(200);
    const body = AuthSessionResponse.parse(session.body);
    expect(body.player.handle).toBe(first.body.player.handle);
    expect(body.isNewPlayer).toBe(false);

    const [wallet] = await db.select().from(wallets).where(eq(wallets.address, first.address));
    expect(wallet).toMatchObject({ verification: 'onchain_verified', verifiedRef: hash });
    const walletDevices = await db
      .select()
      .from(devices)
      .where(eq(devices.walletId, wallet?.id ?? ''));
    expect(walletDevices.map((d) => [d.trust, d.revokeReason]).sort()).toEqual([
      ['asserted', 'wallet_proved_elsewhere'],
      ['verified', null],
    ]);
    // The first (asserted) device and its session are gone.
    const old = await request(app)
      .get('/v1/auth/session')
      .set('Cookie', `wp_session=${firstSession}`);
    expect(old.status).toBe(401);
    expect((await signIn(first.address, { device: first.device })).status).toBe(409);

    const audit = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'wallet.proof_verified'),
          eq(auditLogs.targetId, wallet?.id ?? ''),
        ),
      );
    expect(audit).toHaveLength(1);
  });

  it('a new address can start with a proof: player created with a verified wallet', async () => {
    const address = newAddress();
    const c = await requestChallenge(address);
    const hash = newTx();
    mine(hash, { account: address, challenge: c.challenge });
    expect((await complete(c.id, c.device, hash)).status).toBe(202);
    expect(await status(c.id, c.device)).toEqual({ status: 'confirmed' });
    const session = await signIn(address, { device: c.device });
    expect(session.status).toBe(200);
    const [wallet] = await db.select().from(wallets).where(eq(wallets.address, address));
    expect(wallet?.verification).toBe('onchain_verified');
    const [identity] = await db
      .select()
      .from(authIdentities)
      .where(eq(authIdentities.providerSubject, `11142220:${address}`));
    expect(identity).toBeDefined();
  });

  it('stays pending until N confirmations, then confirms on the next poll', async () => {
    const address = newAddress();
    const c = await requestChallenge(address);
    const hash = newTx();
    mine(hash, { account: address, challenge: c.challenge }, { depth: 1 });
    expect((await complete(c.id, c.device, hash)).status).toBe(202);
    expect(await status(c.id, c.device)).toEqual({ status: 'pending' });
    head += 2n;
    expect(await status(c.id, c.device)).toEqual({ status: 'confirmed' });
  });

  it('an unmined tx stays pending through expiry, then fails after the grace period', async () => {
    const c = await requestChallenge(newAddress());
    expect((await complete(c.id, c.device, newTx())).status).toBe(202);
    clock = new Date(clock.getTime() + 600_000 + 299_000);
    expect(await status(c.id, c.device)).toEqual({ status: 'pending' });
    clock = new Date(clock.getTime() + 2_000);
    expect(await status(c.id, c.device)).toEqual({ status: 'failed', reason: 'expired' });
  });

  it('reverted tx → tx_failed; wrong account, challenge or contract → proof_mismatch', async () => {
    const address = newAddress();
    const cases: [Partial<ProofReceipt>, { account?: string; challenge?: Hex }, string][] = [
      [{ status: 'reverted' }, {}, 'tx_failed'],
      [{}, { account: newAddress() }, 'proof_mismatch'],
      [{}, { challenge: keccak256(toHex('other')) }, 'proof_mismatch'],
      [{ to: `0x${'cd'.repeat(20)}` }, {}, 'proof_mismatch'],
    ];
    for (const [receiptOver, logOver, reason] of cases) {
      const c = await requestChallenge(address);
      const hash = newTx();
      mine(
        hash,
        { account: logOver.account ?? address, challenge: logOver.challenge ?? c.challenge },
        receiptOver,
      );
      expect((await complete(c.id, c.device, hash)).status).toBe(202);
      expect(await status(c.id, c.device)).toEqual({ status: 'failed', reason });
    }
    const rows = await db.select().from(wallets).where(eq(wallets.address, address));
    expect(rows).toHaveLength(0);
  });

  it('one tx per challenge and one challenge per tx', async () => {
    const address = newAddress();
    const a = await requestChallenge(address);
    const hash = newTx();
    expect((await complete(a.id, a.device, hash)).status).toBe(202);
    expect((await complete(a.id, a.device, hash)).status).toBe(202);
    const other = await complete(a.id, a.device, newTx());
    expect(other.status).toBe(409);
    expect(errorOf(other).code).toBe('CONFLICT');

    const b = await requestChallenge(address);
    const reused = await complete(b.id, b.device, hash);
    expect(reused.status).toBe(409);
    expect(errorOf(reused).code).toBe('TX_ALREADY_USED');
  });

  it('RPC outage keeps the proof pending instead of failing the request', async () => {
    const address = newAddress();
    const c = await requestChallenge(address);
    const hash = newTx();
    mine(hash, { account: address, challenge: c.challenge });
    chainDown = true;
    expect((await complete(c.id, c.device, hash)).status).toBe(202);
    expect(await status(c.id, c.device)).toEqual({ status: 'pending' });
    chainDown = false;
    expect(await status(c.id, c.device)).toEqual({ status: 'confirmed' });
  });

  it('concurrent polls confirm once: one device, one audit entry', async () => {
    const first = await newPlayer();
    const c = await requestChallenge(first.address);
    const hash = newTx();
    mine(hash, { account: first.address, challenge: c.challenge }, { depth: 1 });
    expect((await complete(c.id, c.device, hash)).status).toBe(202);
    head += 5n;
    const results = await Promise.all(Array.from({ length: 6 }, () => status(c.id, c.device)));
    expect(results.every((r) => (r as { status: string }).status === 'confirmed')).toBe(true);
    const [wallet] = await db.select().from(wallets).where(eq(wallets.address, first.address));
    const verified = await db
      .select()
      .from(devices)
      .where(and(eq(devices.walletId, wallet?.id ?? ''), eq(devices.trust, 'verified')));
    expect(verified).toHaveLength(1);
    const audit = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'wallet.proof_verified'),
          eq(auditLogs.targetId, wallet?.id ?? ''),
        ),
      );
    expect(audit).toHaveLength(1);
  });
});
