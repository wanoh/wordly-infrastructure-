import { randomBytes } from 'node:crypto';
import { ErrorEnvelope } from '@wordplay/schemas';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config/env.ts';
import { players, sessions } from '../../src/db/schema/index.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { SessionService } from '../../src/modules/identity/session.service.ts';
import { hashSessionToken } from '../../src/modules/identity/session-tokens.ts';
import { testEnv } from '../helpers/env.ts';

const TTL = 30 * 24 * 60 * 60;
const TOUCH = 300;
const ORIGIN = 'http://localhost:3000';

const config = loadConfig(
  testEnv({ DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);

// Controllable clock shared by the service under test.
let clock = new Date('2026-12-07T12:00:00Z');
const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};
const service = new SessionService({
  db,
  secret: config.SESSION_SECRET,
  ttlSeconds: TTL,
  touchSeconds: TOUCH,
  now: () => clock,
});
const app = createApp({
  config,
  logger: pino({ level: 'silent' }),
  readiness: {},
  sessions: service,
});

afterAll(async () => {
  await pool.end();
});

beforeEach(() => {
  clock = new Date('2026-12-07T12:00:00Z');
});

async function newPlayer(status: 'active' | 'suspended' | 'deleted' = 'active') {
  const [player] = await db
    .insert(players)
    .values({ publicHandle: `p-${randomBytes(6).toString('hex')}`, status })
    .returning();
  if (!player) throw new Error('insert failed');
  return player;
}

async function newSession(status?: 'active' | 'suspended' | 'deleted') {
  const player = await newPlayer(status);
  return { player, ...(await service.issue({ playerId: player.id, channel: 'minipay' })) };
}

const cookieHeader = (token: string, csrf?: string) =>
  [`wp_session=${token}`, ...(csrf === undefined ? [] : [`wp_csrf=${csrf}`])].join('; ');
const setCookies = (res: { headers: Record<string, unknown> }) =>
  ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []);

describe('SessionService', () => {
  it('stores only the keyed hash of the token', async () => {
    const { token, session } = await newSession();
    const [row] = await db.select().from(sessions).where(eq(sessions.id, session.sessionId));
    expect(row?.tokenHash.equals(hashSessionToken(config.SESSION_SECRET, token))).toBe(true);
    const raw = await pool.query('select * from sessions where id = $1', [session.sessionId]);
    expect(JSON.stringify(raw.rows)).not.toContain(token);
    expect(row?.expiresAt.getTime()).toBe(clock.getTime() + TTL * 1000);
    expect(row?.channel).toBe('minipay');
  });

  it('authenticates a live session', async () => {
    const { token, session, player } = await newSession();
    const auth = await service.authenticate(token);
    expect(auth).toMatchObject({
      sessionId: session.sessionId,
      playerId: player.id,
      channel: 'minipay',
      refreshed: false,
    });
  });

  it('unknown and malformed tokens → null', async () => {
    expect(await service.authenticate(randomBytes(32).toString('base64url'))).toBeNull();
    expect(await service.authenticate('nope')).toBeNull();
  });

  it('expired session → null', async () => {
    const { token } = await newSession();
    advance(TTL);
    expect(await service.authenticate(token)).toBeNull();
  });

  it('revoked session → null; revoke is idempotent', async () => {
    const { token, session } = await newSession();
    await service.revoke(session.sessionId);
    await service.revoke(session.sessionId);
    expect(await service.authenticate(token)).toBeNull();
  });

  it('suspended or deleted player → null', async () => {
    for (const status of ['suspended', 'deleted'] as const) {
      const { token } = await newSession(status);
      expect(await service.authenticate(token), status).toBeNull();
    }
  });

  it('sliding expiry: no write within the touch interval, extends after it', async () => {
    const { token, session } = await newSession();
    advance(TOUCH - 1);
    const early = await service.authenticate(token);
    expect(early?.refreshed).toBe(false);
    expect(early?.expiresAt.getTime()).toBe(session.expiresAt.getTime());

    advance(2);
    const late = await service.authenticate(token);
    expect(late?.refreshed).toBe(true);
    expect(late?.expiresAt.getTime()).toBe(clock.getTime() + TTL * 1000);

    // A session kept in use never expires; one left idle for a full TTL does.
    advance(TTL - 1);
    expect(await service.authenticate(token)).not.toBeNull();
    advance(TTL);
    expect(await service.authenticate(token)).toBeNull();
  });
});

describe('GET /v1/auth/session', () => {
  it('returns channel, expiry and the session-bound CSRF token', async () => {
    const { token, csrfToken, session } = await newSession();
    const res = await request(app).get('/v1/auth/session').set('Cookie', cookieHeader(token));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      channel: 'minipay',
      expiresAt: session.expiresAt.toISOString(),
      csrfToken,
    });
  });

  it('expired session → 401 and cookies cleared', async () => {
    const { token } = await newSession();
    advance(TTL + 1);
    const res = await request(app).get('/v1/auth/session').set('Cookie', cookieHeader(token));
    expect(res.status).toBe(401);
    expect(setCookies(res).some((c) => c.startsWith('wp_session=;'))).toBe(true);
  });

  it('re-sends both cookies with the new expiry when the session slides', async () => {
    const { token, csrfToken } = await newSession();
    advance(TOUCH + 1);
    const res = await request(app).get('/v1/auth/session').set('Cookie', cookieHeader(token));
    expect(res.status).toBe(200);
    const cookies = setCookies(res);
    const session = cookies.find((c) => c.startsWith(`wp_session=${token};`));
    const csrf = cookies.find((c) => c.startsWith(`wp_csrf=${csrfToken};`));
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/Secure/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(session).toContain(new Date(clock.getTime() + TTL * 1000).toUTCString());
    expect(csrf).toBeDefined();
    expect(csrf).not.toMatch(/HttpOnly/);
  });

  it('an admin-channel session is not a player session', async () => {
    const player = await newPlayer();
    const { token } = await service.issue({ playerId: player.id, channel: 'admin' });
    const res = await request(app).get('/v1/auth/session').set('Cookie', cookieHeader(token));
    expect(res.status).toBe(401);
  });
});

describe('POST /v1/auth/logout (CSRF + Origin)', () => {
  const logout = (cookie: string, headers: Record<string, string> = {}) => {
    let req = request(app).post('/v1/auth/logout').set('Cookie', cookie);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    return req;
  };

  it('missing CSRF header → 403', async () => {
    const { token, csrfToken } = await newSession();
    const res = await logout(cookieHeader(token, csrfToken), { Origin: ORIGIN });
    expect(res.status).toBe(403);
    expect(ErrorEnvelope.parse(res.body).error.code).toBe('FORBIDDEN');
    expect(await service.authenticate(token)).not.toBeNull();
  });

  it('header present but no CSRF cookie → 403', async () => {
    const { token, csrfToken } = await newSession();
    const res = await logout(cookieHeader(token), { Origin: ORIGIN, 'X-CSRF-Token': csrfToken });
    expect(res.status).toBe(403);
  });

  it('header and cookie match each other but belong to another session → 403', async () => {
    const victim = await newSession();
    const attacker = await newSession();
    const res = await logout(cookieHeader(victim.token, attacker.csrfToken), {
      Origin: ORIGIN,
      'X-CSRF-Token': attacker.csrfToken,
    });
    expect(res.status).toBe(403);
    expect(await service.authenticate(victim.token)).not.toBeNull();
  });

  it('header differs from cookie → 403', async () => {
    const { token, csrfToken } = await newSession();
    const res = await logout(cookieHeader(token, csrfToken), {
      Origin: ORIGIN,
      // Flip the last character to a guaranteed-different one.
      'X-CSRF-Token': `${csrfToken.slice(0, -1)}${csrfToken.endsWith('A') ? 'B' : 'A'}`,
    });
    expect(res.status).toBe(403);
  });

  it('wrong or missing Origin → 403 even with a valid CSRF token', async () => {
    const { token, csrfToken } = await newSession();
    for (const headers of [{ Origin: 'https://evil.example' }, {}] as Record<string, string>[]) {
      const res = await logout(cookieHeader(token, csrfToken), {
        ...headers,
        'X-CSRF-Token': csrfToken,
      });
      expect(res.status).toBe(403);
    }
    expect(await service.authenticate(token)).not.toBeNull();
  });

  it('valid request → 204, session revoked, cookies cleared; reuse → 401', async () => {
    const { token, csrfToken, session } = await newSession();
    const headers = { Origin: ORIGIN, 'X-CSRF-Token': csrfToken };
    const res = await logout(cookieHeader(token, csrfToken), headers);
    expect(res.status).toBe(204);
    const cookies = setCookies(res);
    expect(cookies.some((c) => c.startsWith('wp_session=;'))).toBe(true);
    expect(cookies.some((c) => c.startsWith('wp_csrf=;'))).toBe(true);
    const [row] = await db.select().from(sessions).where(eq(sessions.id, session.sessionId));
    expect(row?.revokedAt).not.toBeNull();

    const again = await logout(cookieHeader(token, csrfToken), headers);
    expect(again.status).toBe(401);
  });
});
