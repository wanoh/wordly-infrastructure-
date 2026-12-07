import { randomBytes } from 'node:crypto';
import { AuthSessionResponse, ErrorEnvelope, ProofChallengeResponse } from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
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
import type { ProofVerifier } from '../../src/modules/identity/minipay-auth.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
const PROOF_CONTRACT = `0x${'ab'.repeat(20)}`;
const env = { DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') };
const config = loadConfig(testEnv({ ...env, WALLET_PROOF_ADDRESS: PROOF_CONTRACT }));
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const logger = pino({ level: 'silent' });
const readiness = {};

let clock = new Date('2026-12-07T12:00:00Z');
const now = () => clock;
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const submitted: { challengeId: string; txHash: string }[] = [];
const recordingVerifier: ProofVerifier = {
  submit: (input) => {
    submitted.push(input);
    return Promise.resolve();
  },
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
});

beforeAll(async () => {
  await redis.connect();
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});
beforeEach(() => {
  clock = new Date('2026-12-07T12:00:00Z');
  submitted.length = 0;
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

  it('complete: 503 until the verifier exists (M3-0)', async () => {
    const { id, device } = await issued();
    const res = await complete(app, id, device, txHash());
    expect(res.status).toBe(503);
    expect(errorOf(res).code).toBe('CHAIN_UNAVAILABLE');
  });

  it('complete: hands the lowercased tx to the verifier → 202 confirming', async () => {
    const withVerifier = createApiApp({
      config,
      logger,
      db,
      redis,
      wordSets: new WordSets(db),
      readiness,
      now,
      rateLimiter: noLimits,
      proofVerifier: recordingVerifier,
    });
    const { id, device } = await issued();
    const hash = txHash();
    const res = await complete(withVerifier, id, device, hash);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'confirming' });
    expect(submitted).toEqual([{ challengeId: id, txHash: hash.toLowerCase() }]);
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
