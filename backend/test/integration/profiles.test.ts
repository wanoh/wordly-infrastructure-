import { randomBytes } from 'node:crypto';
import {
  AuthSessionResponse,
  ConsentsView,
  ErrorEnvelope,
  ProfileOptions,
  ProfileView,
  PublicProfileView,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { loadConfig } from '../../src/config/env.ts';
import { consents, moderationReports, playerProfiles, players } from '../../src/db/schema/index.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
const config = loadConfig(
  testEnv({
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    TERMS_VERSION: '2026-12-01',
    PRIVACY_VERSION: '2026-12-02',
    ANALYTICS_CONSENT_VERSION: 'a1',
  }),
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

beforeAll(async () => {
  await redis.connect();
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error;

interface Player {
  handle: string;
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
    handle: body.player.handle,
    id: row?.id ?? '',
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const get = (p: Player, path: string) => request(app).get(path).set('Cookie', p.cookie);
const write = (p: Player, method: 'post' | 'patch' | 'delete', path: string, body?: object) => {
  const agent = request(app);
  const req = agent[method](path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  return body === undefined ? req : req.send(body);
};
const patch = (p: Player, body: object) => write(p, 'patch', '/v1/profile', body);
const uniqueNick = () => `Nick${randomBytes(4).toString('hex')}`.replace(/\d/g, 'x');

describe('GET /v1/profile/options', () => {
  it('is public and lists the configured languages', async () => {
    const res = await request(app).get('/v1/profile/options');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    const options = ProfileOptions.parse(res.body);
    expect(options.languages).toContain('en');
    expect(options.languages.every((l) => l === l.toLowerCase())).toBe(true);
  });
});

describe('GET /v1/profile', () => {
  it('new player: stub profile, private, not onboarded', async () => {
    const p = await newPlayer();
    const res = await get(p, '/v1/profile');
    expect(res.status).toBe(200);
    expect(ProfileView.parse(res.body)).toMatchObject({
      handle: p.handle,
      nickname: null,
      bio: null,
      avatarItemId: null,
      countryCode: null,
      language: 'en',
      visibility: 'private',
      moderationStatus: 'ok',
      onboarded: false,
    });
  });

  it('requires a session', async () => {
    expect((await request(app).get('/v1/profile')).status).toBe(401);
  });
});

describe('PATCH /v1/profile', () => {
  it('normalizes and stores the nickname with its skeleton', async () => {
    const p = await newPlayer();
    const res = await patch(p, { nickname: '  Ｗｏｒｄ   Smith ' });
    expect(res.status).toBe(200);
    expect(ProfileView.parse(res.body).nickname).toBe('Word Smith');
    const [row] = await db.select().from(playerProfiles).where(eq(playerProfiles.playerId, p.id));
    expect(row?.nicknameNorm).toBe('wordsmith');
  });

  it('look-alike of a taken nickname → 409 taken; owner may change case', async () => {
    const owner = await newPlayer();
    const other = await newPlayer();
    const base = `Pauline${randomBytes(2).toString('hex').replace(/\d/g, 'q')}`;
    expect((await patch(owner, { nickname: base })).status).toBe(200);

    const spoof = await patch(other, { nickname: base.replace('l', '1').toUpperCase() });
    expect(spoof.status).toBe(409);
    expect(errorOf(spoof)).toMatchObject({
      code: 'CONFLICT',
      details: { field: 'nickname', reason: 'taken' },
    });

    expect((await patch(owner, { nickname: base.toLowerCase() })).status).toBe(200);
  });

  it('concurrent claims of one nickname: exactly one wins', async () => {
    const [a, b] = await Promise.all([newPlayer(), newPlayer()]);
    const nickname = uniqueNick();
    const statuses = (await Promise.all([patch(a, { nickname }), patch(b, { nickname })]))
      .map((r) => r.status)
      .sort();
    expect(statuses).toEqual([200, 409]);
  });

  it.each([
    ['ab', 'too_short'],
    ['x'.repeat(21), 'too_long'],
    ['emoji😀', 'invalid_characters'],
    ['pаypal', 'mixed_scripts'],
    ['MiniPay Help', 'blocked'],
    ['Adm1n', 'blocked'],
  ])('nickname %j → 400 %s', async (nickname, reason) => {
    const p = await newPlayer();
    const res = await patch(p, { nickname });
    expect(res.status).toBe(400);
    expect(errorOf(res).details).toEqual({ field: 'nickname', reason });
  });

  it('bio: cleaned, filtered, clearable', async () => {
    const p = await newPlayer();
    const ok = await patch(p, { bio: '  Loves\u200B words\u202E  ' });
    expect(ProfileView.parse(ok.body).bio).toBe('Loves words');

    const phone = await patch(p, { bio: 'call +254 700 000 000' });
    expect(phone.status).toBe(400);
    expect(errorOf(phone).details).toEqual({ field: 'bio', reason: 'contains_phone' });
    const url = await patch(p, { bio: 'see t.me/me' });
    expect(errorOf(url).details).toEqual({ field: 'bio', reason: 'contains_url' });

    expect(ProfileView.parse((await patch(p, { bio: null })).body).bio).toBeNull();
    expect(ProfileView.parse((await patch(p, { bio: '   ' })).body).bio).toBeNull();
  });

  it('country: uppercased, validated, clearable', async () => {
    const p = await newPlayer();
    expect(ProfileView.parse((await patch(p, { countryCode: 'ke' })).body).countryCode).toBe('KE');
    for (const bad of ['XX', 'EU', 'ZZ']) {
      const res = await patch(p, { countryCode: bad });
      expect(errorOf(res).details, bad).toEqual({
        field: 'countryCode',
        reason: 'unknown_country',
      });
    }
    expect((await patch(p, { countryCode: 'Kenya' })).status).toBe(400);
    expect(ProfileView.parse((await patch(p, { countryCode: null })).body).countryCode).toBeNull();
  });

  it('language: configured list only; visibility toggles', async () => {
    const p = await newPlayer();
    expect(ProfileView.parse((await patch(p, { language: 'FR' })).body).language).toBe('fr');
    const de = await patch(p, { language: 'de' });
    expect(errorOf(de).details).toEqual({ field: 'language', reason: 'unsupported_language' });
    expect(ProfileView.parse((await patch(p, { visibility: 'public' })).body).visibility).toBe(
      'public',
    );
  });

  it('avatar: nothing is owned yet → 403 ITEM_NOT_OWNED; clearing is fine', async () => {
    const p = await newPlayer();
    const res = await patch(p, { avatarItemId: '0190a3f4-0000-7000-8000-000000000001' });
    expect(res.status).toBe(403);
    expect(errorOf(res).code).toBe('ITEM_NOT_OWNED');
    expect((await patch(p, { avatarItemId: null })).status).toBe(200);
  });

  it('rejects unknown fields, empty patches, and nickname null', async () => {
    const p = await newPlayer();
    expect((await patch(p, { handle: 'mine' })).status).toBe(400);
    expect((await patch(p, {})).status).toBe(400);
    expect((await patch(p, { nickname: null })).status).toBe(400);
  });

  it('needs CSRF and a session', async () => {
    const p = await newPlayer();
    const noCsrf = await request(app)
      .patch('/v1/profile')
      .set('Origin', ORIGIN)
      .set('Cookie', p.cookie)
      .send({ visibility: 'public' });
    expect(noCsrf.status).toBe(403);
    const noSession = await request(app)
      .patch('/v1/profile')
      .set('Origin', ORIGIN)
      .send({ visibility: 'public' });
    expect(noSession.status).toBe(401);
  });
});

describe('consents and onboarding', () => {
  it('nickname + current Terms + Privacy → onboarded', async () => {
    const p = await newPlayer();
    await patch(p, { nickname: uniqueNick() });
    expect(ProfileView.parse((await get(p, '/v1/profile')).body).onboarded).toBe(false);

    const list = ConsentsView.parse((await get(p, '/v1/me/consents')).body);
    expect(list.current).toEqual({ terms: '2026-12-01', privacy: '2026-12-02', analytics: 'a1' });
    expect(list.granted).toEqual([]);

    expect(
      (await write(p, 'post', '/v1/me/consents', { kind: 'terms', version: '2026-12-01' })).status,
    ).toBe(200);
    expect(ProfileView.parse((await get(p, '/v1/profile')).body).onboarded).toBe(false);
    const res = await write(p, 'post', '/v1/me/consents', {
      kind: 'privacy',
      version: '2026-12-02',
    });
    expect(
      ConsentsView.parse(res.body)
        .granted.map((g) => g.kind)
        .sort(),
    ).toEqual(['privacy', 'terms']);
    expect(ProfileView.parse((await get(p, '/v1/profile')).body).onboarded).toBe(true);
  });

  it('a stale version is refused with the current one', async () => {
    const p = await newPlayer();
    const res = await write(p, 'post', '/v1/me/consents', { kind: 'terms', version: 'old' });
    expect(res.status).toBe(400);
    expect(errorOf(res).details).toEqual({ kind: 'terms', currentVersion: '2026-12-01' });
  });

  it('granting twice records one row', async () => {
    const p = await newPlayer();
    for (let i = 0; i < 3; i++) {
      await write(p, 'post', '/v1/me/consents', { kind: 'analytics', version: 'a1' });
    }
    const rows = await db
      .select()
      .from(consents)
      .where(and(eq(consents.playerId, p.id), eq(consents.kind, 'analytics')));
    expect(rows).toHaveLength(1);
  });

  it('analytics can be withdrawn; terms cannot (account deletion instead)', async () => {
    const p = await newPlayer();
    await write(p, 'post', '/v1/me/consents', { kind: 'analytics', version: 'a1' });
    const res = await write(p, 'delete', '/v1/me/consents/analytics');
    expect(res.status).toBe(200);
    expect(ConsentsView.parse(res.body).granted).toEqual([]);
    expect((await write(p, 'delete', '/v1/me/consents/terms')).status).toBe(400);
    expect((await write(p, 'delete', '/v1/me/consents/onchain_publish')).status).toBe(404);
  });
});

describe('GET /v1/players/:handle', () => {
  async function publicPlayer(visibility: 'public' | 'private') {
    const p = await newPlayer();
    await patch(p, { nickname: uniqueNick(), bio: 'Hello there', countryCode: 'GH', visibility });
    return p;
  }

  it('public profile shows bio and country; works without a session, any case', async () => {
    const p = await publicPlayer('public');
    const res = await request(app).get(`/v1/players/${p.handle.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(PublicProfileView.parse(res.body)).toMatchObject({
      handle: p.handle,
      visibility: 'public',
      bio: 'Hello there',
      countryCode: 'GH',
    });
  });

  it('private profile shows only handle, nickname and avatar', async () => {
    const p = await publicPlayer('private');
    const res = await request(app).get(`/v1/players/${p.handle}`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body as object).sort()).toEqual([
      'avatarItemId',
      'handle',
      'nickname',
      'visibility',
    ]);
  });

  it('moderator-hidden text is withheld', async () => {
    const p = await publicPlayer('public');
    await db
      .update(playerProfiles)
      .set({ moderationStatus: 'hidden' })
      .where(eq(playerProfiles.playerId, p.id));
    const body = PublicProfileView.parse((await request(app).get(`/v1/players/${p.handle}`)).body);
    expect(body.nickname).toBeNull();
    expect(body.bio).toBeNull();
    expect(body.countryCode).toBe('GH');
  });

  it('unknown and suspended players → 404 alike', async () => {
    const p = await publicPlayer('public');
    await db.update(players).set({ status: 'suspended' }).where(eq(players.id, p.id));
    expect((await request(app).get(`/v1/players/${p.handle}`)).status).toBe(404);
    expect((await request(app).get('/v1/players/pnobody00000')).status).toBe(404);
    expect((await request(app).get(`/v1/players/${'x'.repeat(40)}`)).status).toBe(404);
  });
});

describe('POST /v1/reports', () => {
  const report = (p: Player, body: object) => write(p, 'post', '/v1/reports', body);

  it('queues one open report per reporter, target and field', async () => {
    const reporter = await newPlayer();
    const target = await newPlayer();
    const body = {
      targetHandle: target.handle.toUpperCase(),
      field: 'nickname',
      reason: 'impersonation',
    };
    for (let i = 0; i < 3; i++) {
      const res = await report(reporter, body);
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ status: 'received' });
    }
    await report(reporter, { ...body, field: 'bio', reason: 'spam' });
    const rows = await db
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.targetPlayerId, target.id));
    expect(rows.map((r) => `${r.field}:${r.reason}:${r.status}`).sort()).toEqual([
      'bio:spam:open',
      'nickname:impersonation:open',
    ]);
  });

  it('self, unknown target, free-text reason → refused', async () => {
    const p = await newPlayer();
    expect((await report(p, { targetHandle: p.handle, field: 'bio', reason: 'spam' })).status).toBe(
      400,
    );
    expect(
      (await report(p, { targetHandle: 'pnobody00000', field: 'bio', reason: 'spam' })).status,
    ).toBe(404);
    expect(
      (await report(p, { targetHandle: p.handle, field: 'bio', reason: 'he lives at 12 Main St' }))
        .status,
    ).toBe(400);
  });
});
