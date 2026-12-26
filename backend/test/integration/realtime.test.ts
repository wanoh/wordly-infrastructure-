import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  PlayerPresenceEnvelope,
  RoomJoinAck,
  RoomStateEnvelope,
  RoomView,
  socketAck,
} from '@wordplay/schemas';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { pino } from 'pino';
import { io as connectClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { createApiServer } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import { games, rooms } from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { RedisRateLimiter, type RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { expireIdleRooms, RoomService } from '../../src/modules/matches/room.service.ts';
import { RedisPresence } from '../../src/modules/realtime/presence.ts';
import { RoomBroadcaster } from '../../src/modules/realtime/room-broadcaster.ts';
import { createEmitterOnly, type Realtime } from '../../src/modules/realtime/socket-server.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
const SOCKET_EVENTS = 12;
const config = loadConfig(
  testEnv({
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    SOCKET_EVENTS_PER_WINDOW: String(SOCKET_EVENTS),
    SOCKET_RATE_WINDOW_SECONDS: '60',
    SOCKET_REAUTH_SECONDS: '5',
    PRESENCE_TTL_SECONDS: '30',
  }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const logger = pino({ level: 'silent' });
/** Real Redis limits for socket events only; REST join limits would trip on 127.0.0.1. */
const socketLimiter = new RedisRateLimiter(redis, randomBytes(32).toString('hex'));
const limiter: RateLimiter = {
  hit: (bucket, key, limit, windowSeconds) =>
    bucket === 'socket-events'
      ? socketLimiter.hit(bucket, key, limit, windowSeconds)
      : Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};

interface Node {
  app: Express;
  http: HttpServer;
  realtime: Realtime;
  url: string;
}
const nodes: Node[] = [];
const clients: Socket[] = [];
let emitter: Realtime;
let workerRooms: RoomService;

async function startNode(): Promise<Node> {
  const api = createApiServer({
    config,
    logger,
    db,
    redis,
    wordSets: new WordSets(db),
    readiness: {},
    rateLimiter: limiter,
  });
  const http = createServer(api.app);
  const realtime = api.attachRealtime(http);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  return { app: api.app, http, realtime, url: `http://127.0.0.1:${String(port)}` };
}

const GAME_ID = `t_${randomBytes(4).toString('hex')}`;

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  await db.insert(games).values({
    id: GAME_ID,
    name: 'Realtime test',
    wordLength: 5,
    maxAttempts: 6,
    modes: ['match'],
    minTier: 'explorer',
    config: { languages: ['en'] },
  });
  nodes.push(await startNode(), await startNode());
  // What the worker process runs: a send-only Socket.IO plus the broadcaster.
  emitter = createEmitterOnly(config.REDIS_URL, logger);
  const presence = new RedisPresence(redis, config.PRESENCE_TTL_SECONDS);
  workerRooms = new RoomService({
    db,
    entitlements: {
      feature: () => Promise.reject(new Error('not in the worker')),
      consumeLimit: () => Promise.reject(new Error('not in the worker')),
    },
    inviteSecret: config.SESSION_SECRET,
    capacity: config.ROOM_CAPACITY,
    idleTtlSeconds: config.ROOM_IDLE_TTL_SECONDS,
    onChange: (change) => {
      broadcaster.onChange(change);
    },
  });
  const broadcaster = new RoomBroadcaster({
    nsp: emitter.nsp,
    rooms: workerRooms,
    presence,
    logger,
    validate: true,
  });
});

afterAll(async () => {
  for (const c of clients) c.disconnect();
  await Promise.allSettled([...nodes.map((n) => n.realtime.close()), emitter.close()]);
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  handle: string;
  cookie: string;
  csrf: string;
}

const node = (i: 0 | 1) => {
  const n = nodes[i];
  if (n === undefined) throw new Error('node not started');
  return n;
};

async function newPlayer(): Promise<Player> {
  const res = await request(node(0).app)
    .post('/v1/auth/minipay/session')
    .set('Origin', ORIGIN)
    .send({ address: `0x${randomBytes(20).toString('hex')}`, chainId: 11142220 });
  expect(res.status).toBe(200);
  const body = AuthSessionResponse.parse(res.body);
  const cookies = ([] as string[]).concat(
    (res.headers['set-cookie'] as string[] | undefined) ?? [],
  );
  const pick = (name: string) => cookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? '';
  return {
    handle: body.player.handle,
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const post = (
  p: Player,
  path: string,
  body: object = {},
  headers: Record<string, string> = {},
  on = 0 as 0 | 1,
) => {
  const req = request(node(on).app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req.send(body);
};

async function hostRoom(p: Player): Promise<RoomView> {
  const res = await post(p, '/v1/rooms', { gameId: GAME_ID }, { 'Idempotency-Key': randomUUID() });
  expect(res.status).toBe(201);
  return RoomView.parse(res.body);
}

function open(
  p: Player | null,
  on: 0 | 1,
  options: { origin?: string; namespace?: string } = {},
): Socket {
  const socket = connectClient(`${node(on).url}${options.namespace ?? '/play'}`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: {
      origin: options.origin ?? ORIGIN,
      ...(p === null ? {} : { cookie: p.cookie }),
    },
  });
  clients.push(socket);
  return socket;
}

async function connect(p: Player, on: 0 | 1): Promise<Socket> {
  const socket = open(p, on);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

async function connectError(socket: Socket): Promise<{ message: string; code?: string }> {
  return new Promise((resolve) => {
    socket.once('connect_error', (err: Error & { data?: { code?: string } }) => {
      resolve({ message: err.message, ...(err.data?.code ? { code: err.data.code } : {}) });
    });
  });
}

const anyAck = socketAck(z.unknown());
async function send(socket: Socket, event: string, payload?: unknown) {
  const raw: unknown = await socket.timeout(5000).emitWithAck(event, payload);
  return anyAck.parse(raw);
}

async function joinSocket(socket: Socket, roomId: string) {
  const ack = await send(socket, 'room:join', { roomId });
  if (!ack.ok) throw new Error(`room:join failed: ${ack.error.code}`);
  return RoomJoinAck.parse(ack.data);
}

/** Resolves with the next `event` envelope matching `match`, or rejects after a timeout. */
function next<S extends z.ZodType>(
  socket: Socket,
  event: string,
  schema: S,
  match: (e: z.output<S>) => boolean = () => true,
  timeoutMs = 5000,
): Promise<z.output<S>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`no ${event} within ${String(timeoutMs)} ms`));
    }, timeoutMs);
    const listener = (raw: unknown) => {
      const parsed = schema.parse(raw);
      if (!match(parsed)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(parsed);
    };
    socket.on(event, listener);
  });
}

/** Collects every `event` for `ms`, to prove something did NOT arrive. */
async function quietFor(socket: Socket, event: string, ms = 600): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (raw: unknown) => seen.push(raw);
  socket.on(event, listener);
  await new Promise((r) => setTimeout(r, ms));
  socket.off(event, listener);
  return seen;
}

// ---------------------------------------------------------------------------------------

describe('handshake', () => {
  it('needs a session cookie', async () => {
    expect(await connectError(open(null, 0))).toMatchObject({ code: 'UNAUTHENTICATED' });
    const forged = { handle: 'x', cookie: 'wp_session=forged', csrf: '' };
    expect(await connectError(open(forged, 0))).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('refuses other origins and the default namespace', async () => {
    const p = await newPlayer();
    const evil = await connectError(open(p, 0, { origin: 'https://evil.example' }));
    expect(evil.code).toBeUndefined();
    expect(await connectError(open(p, 0, { namespace: '/' }))).toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('room:join', () => {
  it('is for current members only, and validates its payload', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const stranger = await newPlayer();
    const s = await connect(stranger, 0);
    expect(await send(s, 'room:join', { roomId: room.id })).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(await send(s, 'room:join', { roomId: 'nope' })).toEqual({
      ok: false,
      error: { code: 'VALIDATION_FAILED' },
    });
    expect(await send(s, 'room:join')).toEqual({ ok: false, error: { code: 'VALIDATION_FAILED' } });

    const h = await connect(host, 0);
    const ack = await joinSocket(h, room.id);
    expect(ack.room).toMatchObject({ id: room.id, seq: 1, code: room.code });
    expect(ack.room).not.toHaveProperty('myRole');
    expect(ack.connected).toEqual([host.handle]);
  });
});

describe('room events across two API nodes', () => {
  it('broadcasts REST joins, presence, ready flags and leaves to every node', async () => {
    const host = await newPlayer();
    const guest = await newPlayer();
    const room = await hostRoom(host);
    const h = await connect(host, 0);
    await joinSocket(h, room.id);

    // REST join through node B reaches the host's socket on node A.
    const joinedState = next(h, 'room:state', RoomStateEnvelope, (e) => e.seq === 2);
    expect((await post(guest, '/v1/rooms/join', { code: room.code }, {}, 1)).status).toBe(200);
    const joined = await joinedState;
    expect(joined).toMatchObject({ type: 'room:state', roomId: room.id, seq: 2 });
    expect(joined.payload.members.map((m) => m.handle)).toEqual([host.handle, guest.handle]);

    // Guest connects on node B: host hears presence.
    const arrived = next(h, 'match:player_presence', PlayerPresenceEnvelope);
    const g = await connect(guest, 1);
    const guestAck = await joinSocket(g, room.id);
    expect(guestAck.connected.sort()).toEqual([guest.handle, host.handle].sort());
    expect((await arrived).payload).toEqual({ playerHandle: guest.handle, connected: true });

    // Ready on node B → room:state on both nodes; repeating it changes nothing.
    const hostSees = next(h, 'room:state', RoomStateEnvelope, (e) => e.seq === 3);
    const guestSees = next(g, 'room:state', RoomStateEnvelope, (e) => e.seq === 3);
    expect(await send(g, 'room:ready', { ready: true })).toEqual({ ok: true, data: { seq: 3 } });
    for (const e of await Promise.all([hostSees, guestSees])) {
      expect(e.payload.members.find((m) => m.handle === guest.handle)?.ready).toBe(true);
    }
    expect(await send(g, 'room:ready', { ready: true })).toEqual({ ok: true, data: { seq: 3 } });

    // Leave over the socket: host sees one member; the guest hears nothing more.
    const left = next(h, 'room:state', RoomStateEnvelope, (e) => e.seq === 4);
    expect(await send(g, 'room:leave', { roomId: room.id })).toEqual({
      ok: true,
      data: { seq: 4 },
    });
    expect((await left).payload.members.map((m) => m.handle)).toEqual([host.handle]);
    const guestQuiet = quietFor(g, 'room:state');
    expect(await send(h, 'room:ready', { ready: true })).toMatchObject({ ok: true });
    expect(await guestQuiet).toEqual([]);
    expect(await send(g, 'room:ready', { ready: false })).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
  });

  it('announces a disconnect once the last socket of a player is gone', async () => {
    const host = await newPlayer();
    const guest = await newPlayer();
    const room = await hostRoom(host);
    await post(guest, '/v1/rooms/join', { code: room.code });
    const h = await connect(host, 0);
    await joinSocket(h, room.id);
    const g1 = await connect(guest, 0);
    const g2 = await connect(guest, 1);
    await joinSocket(g1, room.id);
    await joinSocket(g2, room.id);

    const early = quietFor(h, 'match:player_presence', 500);
    g1.disconnect();
    expect(await early).toEqual([]);
    const gone = next(h, 'match:player_presence', PlayerPresenceEnvelope);
    g2.disconnect();
    expect((await gone).payload).toEqual({ playerHandle: guest.handle, connected: false });
  });

  it('sends the final state when the host closes the room, then nothing', async () => {
    const host = await newPlayer();
    const guest = await newPlayer();
    const room = await hostRoom(host);
    await post(guest, '/v1/rooms/join', { code: room.code });
    const h = await connect(host, 0);
    const g = await connect(guest, 1);
    await joinSocket(h, room.id);
    await joinSocket(g, room.id);

    const closed = next(g, 'room:state', RoomStateEnvelope, (e) => e.payload.status === 'closed');
    expect((await post(host, `/v1/rooms/${room.id}/close`)).status).toBe(204);
    const final = await closed;
    expect(final.payload.members).toEqual([]);
    expect(final.payload.code).toBeUndefined();
    // Refused either way: ROOM_CLOSED if this lands before the cross-node channel removal,
    // NOT_FOUND (no room joined) after it.
    const late = await send(g, 'room:ready', { ready: true });
    expect(late.ok).toBe(false);
    expect(late.ok ? '' : late.error.code).toMatch(/^(ROOM_CLOSED|NOT_FOUND)$/);
  });

  it('delivers expiry from the worker process to sockets on the API nodes', async () => {
    const host = await newPlayer();
    const room = await hostRoom(host);
    const h = await connect(host, 1);
    await joinSocket(h, room.id);
    const expired = next(h, 'room:state', RoomStateEnvelope, (e) => e.payload.status === 'expired');
    // Only this room is made idle: a sweep at a future time would expire every other test
    // file's open rooms as well.
    await db
      .update(rooms)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(rooms.id, room.id));
    const changes = await expireIdleRooms(db, new Date());
    expect(changes.map((c) => c.roomId)).toContain(room.id);
    workerRooms.publish(changes);
    expect((await expired).roomId).toBe(room.id);
  });
});

describe('limits', () => {
  it('rate-limits client events per player across sockets', async () => {
    const p = await newPlayer();
    const a = await connect(p, 0);
    const b = await connect(p, 1);
    const acks = [];
    for (let i = 0; i < SOCKET_EVENTS + 2; i++) {
      acks.push(await send(i % 2 === 0 ? a : b, 'room:ready', { ready: true }));
    }
    expect(acks.slice(0, SOCKET_EVENTS).every((x) => !x.ok && x.error.code === 'NOT_FOUND')).toBe(
      true,
    );
    expect(acks.slice(SOCKET_EVENTS)).toEqual([
      { ok: false, error: { code: 'RATE_LIMITED' } },
      { ok: false, error: { code: 'RATE_LIMITED' } },
    ]);
  });

  it('ends the socket once its session is revoked', async () => {
    const p = await newPlayer();
    const s = await connect(p, 0);
    const res = await post(p, '/v1/auth/logout');
    expect(res.status).toBe(204);
    await new Promise((r) => setTimeout(r, config.SOCKET_REAUTH_SECONDS * 1000 + 200));
    const disconnected = new Promise<void>((resolve) =>
      s.once('disconnect', () => {
        resolve();
      }),
    );
    expect(await send(s, 'room:ready', { ready: true })).toEqual({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
    await disconnected;
  }, 15_000);
});
