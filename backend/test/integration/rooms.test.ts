import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  CurrentRoomResponse,
  ErrorEnvelope,
  RoomView,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import { games, players, roomMembers, rooms, usageCounters } from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { RedisLockout, type Lockout } from '../../src/http/lockout.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { startMaintenance } from '../../src/jobs/maintenance.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { expireIdleRooms } from '../../src/modules/matches/room.service.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
/** Explorer `rooms.create_daily_limit` from `seed:plans` (D-15). */
const CREATE_LIMIT = 3;
const IDLE_MS = 30 * 60 * 1000;
const config = loadConfig(
  testEnv({ DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const noLockout: Lockout = {
  lockedFor: () => Promise.resolve(0),
  recordFailure: () => Promise.resolve(),
};
// Clock starts in its own year so usage counters never meet another file's.
let clock = new Date('2033-05-02T10:00:00Z');
const appWith = (lockout: Lockout) =>
  createApiApp({
    config,
    logger: pino({ level: 'silent' }),
    db,
    redis,
    wordSets: new WordSets(db),
    readiness: {},
    now: () => clock,
    rateLimiter: noLimits,
    lockout,
  });
const app = appWith(noLockout);

const GAME_ID = `r_${randomBytes(4).toString('hex')}`;
const SOLO_GAME_ID = `r_${randomBytes(4).toString('hex')}`;

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  const game = {
    wordLength: 5,
    maxAttempts: 6,
    minTier: 'explorer',
    config: { languages: ['en'] },
  };
  await db.insert(games).values([
    { ...game, id: GAME_ID, name: 'Rooms test', modes: ['daily', 'practice', 'match'] },
    { ...game, id: SOLO_GAME_ID, name: 'Solo only', modes: ['daily', 'practice'] },
  ]);
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error;

interface Player {
  id: string;
  handle: string;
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
    handle: body.player.handle,
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const get = (p: Player, path: string, on = app) => request(on).get(path).set('Cookie', p.cookie);
const post = (
  p: Player,
  path: string,
  body: object = {},
  headers: Record<string, string> = {},
  on = app,
) => {
  const req = request(on)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req.send(body);
};
const createRoom = (p: Player, key: string = randomUUID(), gameId = GAME_ID) =>
  post(p, '/v1/rooms', { gameId }, { 'Idempotency-Key': key });

async function hostRoom(p: Player): Promise<RoomView> {
  const res = await createRoom(p);
  expect(res.status).toBe(201);
  return RoomView.parse(res.body);
}
const join = (p: Player, body: object, on = app) => post(p, '/v1/rooms/join', body, {}, on);
const current = async (p: Player) =>
  CurrentRoomResponse.parse((await get(p, '/v1/rooms/current')).body).room;

async function roomsCreatedToday(p: Player): Promise<number> {
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.playerId, p.id),
        eq(usageCounters.featureKey, 'rooms.create_daily_limit'),
      ),
    );
  return row?.count ?? 0;
}

// ---------------------------------------------------------------------------------------

describe('POST /v1/rooms', () => {
  it('creates an open room with the caller as host, a code and an invite token', async () => {
    const host = await newPlayer();
    const res = await createRoom(host);
    expect(res.status).toBe(201);
    const room = RoomView.parse(res.body);
    expect(room).toMatchObject({
      gameId: GAME_ID,
      capacity: 2,
      status: 'open',
      currentMatchId: null,
      myRole: 'host',
      members: [{ handle: host.handle, role: 'host', ready: false }],
      expiresAt: new Date(clock.getTime() + IDLE_MS).toISOString(),
    });
    expect(room.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(room.inviteToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(await current(host)).toEqual(room);
  });

  it('needs an Idempotency-Key, replays it, and counts one creation', async () => {
    const host = await newPlayer();
    expect(errorOf(await post(host, '/v1/rooms', { gameId: GAME_ID })).code).toBe(
      'VALIDATION_FAILED',
    );
    const key = randomUUID();
    const first = await createRoom(host, key);
    const again = await createRoom(host, key);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(await roomsCreatedToday(host)).toBe(1);
  });

  it('refuses unknown games, games without head-to-head and unknown settings', async () => {
    const host = await newPlayer();
    expect(errorOf(await createRoom(host, randomUUID(), 'nope_game')).code).toBe('NOT_FOUND');
    expect(errorOf(await createRoom(host, randomUUID(), SOLO_GAME_ID)).code).toBe(
      'VALIDATION_FAILED',
    );
    const res = await post(
      host,
      '/v1/rooms',
      { gameId: GAME_ID, settings: { capacity: 8 } },
      { 'Idempotency-Key': randomUUID() },
    );
    expect(errorOf(res).code).toBe('VALIDATION_FAILED');
    expect(await roomsCreatedToday(host)).toBe(0);
  });

  it('enforces rooms.create_daily_limit (Explorer: 3 per day)', async () => {
    const host = await newPlayer();
    for (let i = 0; i < CREATE_LIMIT; i++) {
      const room = await hostRoom(host);
      expect((await post(host, `/v1/rooms/${room.id}/close`)).status).toBe(204);
    }
    const res = await createRoom(host);
    expect(res.status).toBe(403);
    expect(errorOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { feature: 'rooms.create_daily_limit', limit: CREATE_LIMIT },
    });
  });

  it('refuses a second live room and does not use an allowance for it', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const res = await createRoom(host);
    expect(res.status).toBe(409);
    expect(errorOf(res)).toMatchObject({ code: 'CONFLICT', details: { roomId: room.id } });
    expect(await roomsCreatedToday(host)).toBe(1);
  });

  it('lets concurrent creates by one player make exactly one room', async () => {
    const host = await newPlayer();
    const results = await Promise.all(Array.from({ length: 5 }, () => createRoom(host)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(errorOf(r).code).toBe('CONFLICT');
    }
    expect(await roomsCreatedToday(host)).toBe(1);
  });

  it('requires sign-in and CSRF', async () => {
    const res = await request(app)
      .post('/v1/rooms')
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', randomUUID())
      .send({ gameId: GAME_ID });
    expect(errorOf(res).code).toBe('UNAUTHENTICATED');
    const host = await newPlayer();
    const noCsrf = await request(app)
      .post('/v1/rooms')
      .set('Origin', ORIGIN)
      .set('Cookie', host.cookie)
      .set('Idempotency-Key', randomUUID())
      .send({ gameId: GAME_ID });
    expect(errorOf(noCsrf).code).toBe('FORBIDDEN');
  });
});

describe('POST /v1/rooms/join', () => {
  it('joins by code (any case, with dashes) and by invite token', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guest = await newPlayer();
    const typed = `${room.code?.slice(0, 3).toLowerCase() ?? ''}-${room.code?.slice(3) ?? ''}`;
    const res = await join(guest, { code: typed });
    expect(res.status).toBe(200);
    const joined = RoomView.parse(res.body);
    expect(joined.myRole).toBe('player');
    expect(joined.members.map((m) => [m.handle, m.role])).toEqual([
      [host.handle, 'host'],
      [guest.handle, 'player'],
    ]);
    expect(joined.code).toBe(room.code);
    expect(joined.inviteToken).toBe(room.inviteToken);

    const host2 = await newPlayer();
    const room2 = await hostRoom(host2);
    const guest2 = await newPlayer();
    const byToken = await join(guest2, { inviteToken: room2.inviteToken });
    expect(byToken.status).toBe(200);
    expect(RoomView.parse(byToken.body).id).toBe(room2.id);
  });

  it('is idempotent for a member and refuses a full room', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guest = await newPlayer();
    expect((await join(guest, { code: room.code })).status).toBe(200);
    expect((await join(guest, { code: room.code })).status).toBe(200);
    expect((await join(host, { inviteToken: room.inviteToken })).status).toBe(200);
    const third = await newPlayer();
    const res = await join(third, { code: room.code });
    expect(res.status).toBe(409);
    expect(errorOf(res).code).toBe('ROOM_FULL');
  });

  it('admits exactly one of two players racing for the last seat', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const [a, b] = await Promise.all([newPlayer(), newPlayer()]);
    const results = await Promise.all([a, b].map((p) => join(p, { code: room.code })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const view = RoomView.parse((await get(host, `/v1/rooms/${room.id}`)).body);
    expect(view.members).toHaveLength(2);
  });

  it('refuses a player who is already in another room', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const other = await newPlayer();
    const mine = await hostRoom(other);
    const res = await join(other, { code: room.code });
    expect(errorOf(res)).toMatchObject({ code: 'CONFLICT', details: { roomId: mine.id } });
  });

  it('answers NOT_FOUND for unknown codes and tokens, ROOM_CLOSED for a closed invite', async () => {
    const guest = await newPlayer();
    expect(errorOf(await join(guest, { code: 'ZZZZZZ' })).code).toBe('NOT_FOUND');
    expect(errorOf(await join(guest, { inviteToken: 'A'.repeat(22) })).code).toBe('NOT_FOUND');
    expect(errorOf(await join(guest, { code: 'ABC' })).code).toBe('VALIDATION_FAILED');

    const host = await newPlayer();
    const room = await hostRoom(host);
    expect((await post(host, `/v1/rooms/${room.id}/close`)).status).toBe(204);
    expect(errorOf(await join(guest, { code: room.code })).code).toBe('NOT_FOUND');
    expect(errorOf(await join(guest, { inviteToken: room.inviteToken })).code).toBe('ROOM_CLOSED');
  });

  it('locks joining after repeated wrong codes, per player and per IP', async () => {
    const lockout = new RedisLockout(redis, randomBytes(32).toString('hex'), {
      maxFailures: 3,
      lockSeconds: 900,
    });
    const locked = appWith(lockout);
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guesser = await newPlayer();
    for (let i = 0; i < 3; i++) {
      expect(errorOf(await join(guesser, { code: 'ZZZZZZ' }, locked)).code).toBe('NOT_FOUND');
    }
    const res = await join(guesser, { code: room.code }, locked);
    expect(res.status).toBe(429);
    expect(errorOf(res).code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(890);
    // Same IP (all tests come from 127.0.0.1), different player: also locked.
    const neighbour = await newPlayer();
    expect((await join(neighbour, { code: room.code }, locked)).status).toBe(429);
    // Without the lockout the same join works: the code was never the problem.
    expect((await join(guesser, { code: room.code })).status).toBe(200);
  });
});

describe('room seq', () => {
  it('rises with every change and stays put on reads', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    expect(room.seq).toBe(1);
    const guest = await newPlayer();
    const joined = RoomView.parse((await join(guest, { code: room.code })).body);
    expect(joined.seq).toBe(2);
    expect(RoomView.parse((await join(guest, { code: room.code })).body).seq).toBe(2);
    expect(RoomView.parse((await get(host, `/v1/rooms/${room.id}`)).body).seq).toBe(2);
    await post(guest, `/v1/rooms/${room.id}/leave`);
    expect(RoomView.parse((await get(host, `/v1/rooms/${room.id}`)).body).seq).toBe(3);
    await post(host, `/v1/rooms/${room.id}/close`);
    expect(RoomView.parse((await get(host, `/v1/rooms/${room.id}`)).body).seq).toBe(4);
  });
});

describe('GET /v1/rooms/:id', () => {
  it('is for members and past members only; code and invite only for current members', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guest = await newPlayer();
    await join(guest, { code: room.code });
    const stranger = await newPlayer();
    expect(errorOf(await get(stranger, `/v1/rooms/${room.id}`)).code).toBe('NOT_FOUND');
    expect(errorOf(await get(stranger, '/v1/rooms/not-a-uuid')).code).toBe('NOT_FOUND');

    expect((await post(guest, `/v1/rooms/${room.id}/leave`)).status).toBe(204);
    const seen = RoomView.parse((await get(guest, `/v1/rooms/${room.id}`)).body);
    expect(seen.myRole).toBeNull();
    expect(seen.code).toBeUndefined();
    expect(seen.inviteToken).toBeUndefined();
    expect(seen.members.map((m) => m.handle)).toEqual([host.handle]);
  });
});

describe('leave and close', () => {
  it('hands the host role to the longest-present member, and closes when empty', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guest = await newPlayer();
    await join(guest, { code: room.code });

    expect((await post(host, `/v1/rooms/${room.id}/leave`)).status).toBe(204);
    expect((await post(host, `/v1/rooms/${room.id}/leave`)).status).toBe(204);
    const after = RoomView.parse((await get(guest, `/v1/rooms/${room.id}`)).body);
    expect(after.myRole).toBe('host');
    expect(after.members).toEqual([
      expect.objectContaining({ handle: guest.handle, role: 'host' }),
    ]);
    const [row] = await db.select().from(rooms).where(eq(rooms.id, room.id));
    expect(row?.hostPlayerId).toBe(guest.id);

    // The old host can come back while there is a seat, as a player.
    const back = RoomView.parse((await join(host, { code: room.code })).body);
    expect(back.myRole).toBe('player');
    await post(host, `/v1/rooms/${room.id}/leave`);

    expect((await post(guest, `/v1/rooms/${room.id}/leave`)).status).toBe(204);
    const closed = RoomView.parse((await get(guest, `/v1/rooms/${room.id}`)).body);
    expect(closed.status).toBe('closed');
    expect(closed.members).toEqual([]);
    expect(await current(guest)).toBeNull();
  });

  it('lets only the host close; closing releases everyone', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guest = await newPlayer();
    await join(guest, { code: room.code });
    const stranger = await newPlayer();

    expect(errorOf(await post(guest, `/v1/rooms/${room.id}/close`)).code).toBe('FORBIDDEN');
    expect(errorOf(await post(stranger, `/v1/rooms/${room.id}/close`)).code).toBe('NOT_FOUND');
    expect(errorOf(await post(stranger, `/v1/rooms/${room.id}/leave`)).code).toBe('NOT_FOUND');
    expect((await post(host, `/v1/rooms/${room.id}/close`)).status).toBe(204);
    expect((await post(host, `/v1/rooms/${room.id}/close`)).status).toBe(204);
    expect(await current(host)).toBeNull();
    expect(await current(guest)).toBeNull();
    const live = await db.select().from(roomMembers).where(eq(roomMembers.roomId, room.id));
    expect(live.every((m) => m.leftAt !== null && !m.ready)).toBe(true);
    // Both are free to start or join another room.
    expect((await createRoom(guest)).status).toBe(201);
  });
});

describe('idle expiry', () => {
  it('slides with activity and expires idle rooms, even before the job runs', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const guest = await newPlayer();
    const late = await newPlayer();
    const created = clock;
    try {
      clock = new Date(created.getTime() + 20 * 60 * 1000);
      const joined = RoomView.parse((await join(guest, { code: room.code })).body);
      expect(joined.expiresAt).toBe(new Date(clock.getTime() + IDLE_MS).toISOString());

      // 31 minutes after creation, but only 11 after the join: still open.
      clock = new Date(created.getTime() + 31 * 60 * 1000);
      expect((await current(host))?.status).toBe('open');

      clock = new Date(created.getTime() + 51 * 60 * 1000);
      expect(await current(host)).toBeNull();
      const seen = RoomView.parse((await get(host, `/v1/rooms/${room.id}`)).body);
      expect(seen.status).toBe('expired');
      expect(seen.code).toBeUndefined();
      expect(errorOf(await join(late, { code: room.code })).code).toBe('ROOM_CLOSED');
      // A stale membership does not block a new room.
      expect((await createRoom(guest)).status).toBe(201);

      // The guest's new room already expired the stale one inline; the sweep ends an idle
      // room as one change. It runs at real time on a room made idle for it: a sweep at this
      // file's 2033 clock would expire the open rooms of every other test file too.
      const idle = await hostRoom(await newPlayer());
      await db
        .update(rooms)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(rooms.id, idle.id));
      const changes = await expireIdleRooms(db, new Date());
      expect(changes).toContainEqual(expect.objectContaining({ roomId: idle.id, ended: true }));
      expect(changes.every((c) => c.ended)).toBe(true);
      expect(changes.map((c) => c.roomId)).not.toContain(room.id);
      const [row] = await db.select().from(rooms).where(eq(rooms.id, room.id));
      expect(row?.status).toBe('expired');
      const members = await db.select().from(roomMembers).where(eq(roomMembers.roomId, room.id));
      expect(members.every((m) => m.leftAt !== null)).toBe(true);
    } finally {
      clock = created;
    }
  });

  it('runs as a scheduled BullMQ job in the worker', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    await db
      .update(rooms)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(rooms.id, room.id));
    const maintenance = await startMaintenance({
      connection: { url: config.REDIS_URL, maxRetriesPerRequest: null },
      db,
      logger: pino({ level: 'silent' }),
      roomSweepEveryMs: 200,
      prefix: `test-${randomBytes(4).toString('hex')}`,
    });
    try {
      await expect
        .poll(async () => (await db.select().from(rooms).where(eq(rooms.id, room.id)))[0]?.status, {
          timeout: 10_000,
          interval: 100,
        })
        .toBe('expired');
    } finally {
      await maintenance.close();
    }
  });
});
