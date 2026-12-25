import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  MatchCountdownEnvelope,
  MatchEndedEnvelope,
  MatchGuessResultPayload,
  MatchProgressEnvelope,
  MatchStartAck,
  MatchStartedEnvelope,
  MatchView,
  RoomStateEnvelope,
  RoomView,
  socketAck,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { pino } from 'pino';
import { io as connectClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { createApiServer, type ApiServer } from '../../src/api.ts';
import { loadConfig, type Config } from '../../src/config/env.ts';
import {
  gameSessions,
  games,
  matchEvents,
  matchPlayers,
  matches,
  players,
  words,
} from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { startMatchWorker } from '../../src/jobs/match-timers.ts';
import { importWordList } from '../../src/modules/games/word-list.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import type { MatchTimers } from '../../src/modules/matches/match.service.ts';
import type { Realtime } from '../../src/modules/realtime/socket-server.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
/** 3-letter words are used by no other test file, so this file owns the en:3 word set. */
const WORD_LENGTH = 3;
const MAX_ATTEMPTS = 6;
const GAME_ID = `m_${randomBytes(4).toString('hex')}`;
const ANSWERS = ['CAB', 'DAB', 'FAB', 'GAB', 'JAB', 'LAB', 'NAB', 'TAB'];
const ALLOWED = ['ZZZ', 'ZZY', 'ZZX', 'ZZW', 'ZZV', 'ZZU', 'ZZT'];

const env = (extra: Record<string, string> = {}) =>
  loadConfig(
    testEnv({
      DATABASE_URL: inject('databaseUrl'),
      REDIS_URL: inject('redisUrl'),
      MATCH_DURATION_SECONDS: '300',
      MATCH_COUNTDOWN_SECONDS: '3',
      MATCH_DISCONNECT_GRACE_SECONDS: '60',
      ...extra,
    }),
  );
const config = env();
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const logger = pino({ level: 'silent' });
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const wordSets = new WordSets(db);

/** The API's clock; the tests move it instead of waiting. */
let clock = new Date();
const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

/** Timers the test fires by hand (BullMQ itself is covered by the last test). */
const armed: { kind: 'start' | 'deadline' | 'grace'; matchId: string; playerId?: string }[] = [];
const recordingTimers: MatchTimers = {
  scheduleStart: (matchId) => {
    armed.push({ kind: 'start', matchId });
    return Promise.resolve();
  },
  scheduleDeadline: (matchId) => {
    armed.push({ kind: 'deadline', matchId });
    return Promise.resolve();
  },
  scheduleGrace: (matchId, playerId) => {
    armed.push({ kind: 'grace', matchId, playerId });
    return Promise.resolve();
  },
};

interface Node {
  api: ApiServer;
  app: Express;
  http: HttpServer;
  realtime: Realtime;
  url: string;
}
const nodes: Node[] = [];
const clients: Socket[] = [];

async function startNode(cfg: Config, opts: { fakeClock: boolean }): Promise<Node> {
  const api = createApiServer({
    config: cfg,
    logger,
    db,
    redis,
    wordSets,
    readiness: {},
    rateLimiter: noLimits,
    ...(opts.fakeClock ? { now: () => clock, matchTimers: recordingTimers } : {}),
  });
  const http = createServer(api.app);
  const realtime = api.attachRealtime(http);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  const n = { api, app: api.app, http, realtime, url: `http://127.0.0.1:${String(port)}` };
  nodes.push(n);
  return n;
}

let main: Node;

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  await db.insert(games).values({
    id: GAME_ID,
    name: 'Match test',
    wordLength: WORD_LENGTH,
    maxAttempts: MAX_ATTEMPTS,
    modes: ['match'],
    minTier: 'explorer',
    config: { languages: ['en'] },
  });
  const common = {
    language: 'en' as const,
    wordLength: WORD_LENGTH,
    license: 'CC0-1.0',
    source: 'test',
    publish: true,
  };
  await importWordList(db, {
    ...common,
    kind: 'answer',
    version: `a-${GAME_ID}`,
    content: ANSWERS.join('\n'),
  });
  await importWordList(db, {
    ...common,
    kind: 'allowed',
    version: `w-${GAME_ID}`,
    content: ALLOWED.join('\n'),
  });
  await wordSets.load();
  main = await startNode(config, { fakeClock: true });
});

afterAll(async () => {
  for (const c of clients) c.disconnect();
  // Let the servers' disconnect handlers (presence, grace) finish before Redis closes.
  await new Promise((r) => setTimeout(r, 1000));
  await Promise.allSettled(nodes.map((n) => n.realtime.close()));
  await Promise.allSettled(nodes.map((n) => n.api.close()));
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  id: string;
  handle: string;
  cookie: string;
  csrf: string;
}

async function newPlayer(): Promise<Player> {
  const res = await request(main.app)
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
  if (row === undefined) throw new Error('player row missing');
  return {
    id: row.id,
    handle: body.player.handle,
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const post = (p: Player, path: string, body: object = {}, headers: Record<string, string> = {}) => {
  const req = request(main.app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req.send(body);
};
const get = (p: Player, path: string, app: Express = main.app) =>
  request(app).get(path).set('Origin', ORIGIN).set('Cookie', p.cookie);

async function connect(p: Player, n: Node = main): Promise<Socket> {
  const socket = connectClient(`${n.url}/play`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: { origin: ORIGIN, cookie: p.cookie },
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

const anyAck = socketAck(z.unknown());
async function send(socket: Socket, event: string, payload?: unknown) {
  const raw: unknown = await socket.timeout(20_000).emitWithAck(event, payload);
  return anyAck.parse(raw);
}
async function ok<S extends z.ZodType>(
  socket: Socket,
  event: string,
  payload: unknown,
  schema: S,
): Promise<z.output<S>> {
  const ack = await send(socket, event, payload);
  if (!ack.ok) throw new Error(`${event} failed: ${ack.error.code}`);
  return schema.parse(ack.data);
}

function next<S extends z.ZodType>(
  socket: Socket,
  event: string,
  schema: S,
  match: (e: z.output<S>) => boolean = () => true,
  timeoutMs = 20_000,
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

async function quietFor(socket: Socket, event: string, ms = 500): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (raw: unknown) => seen.push(raw);
  socket.on(event, listener);
  await new Promise((r) => setTimeout(r, ms));
  socket.off(event, listener);
  return seen;
}

interface Table {
  host: Player;
  guest: Player;
  room: RoomView;
  h: Socket;
  g: Socket;
}

/** Two players in a room, both sockets joined and ready. */
async function table(n: Node = main): Promise<Table> {
  const [host, guest] = [await newPlayer(), await newPlayer()];
  const res = await post(
    host,
    '/v1/rooms',
    { gameId: GAME_ID },
    { 'Idempotency-Key': randomUUID() },
  );
  expect(res.status).toBe(201);
  const room = RoomView.parse(res.body);
  expect((await post(guest, '/v1/rooms/join', { code: room.code })).status).toBe(200);
  const [h, g] = [await connect(host, n), await connect(guest, n)];
  for (const s of [h, g]) {
    expect(await send(s, 'room:join', { roomId: room.id })).toMatchObject({ ok: true });
  }
  for (const s of [h, g]) {
    expect(await send(s, 'room:ready', { ready: true })).toMatchObject({ ok: true });
  }
  return { host, guest, room, h, g };
}

const answerOf = async (matchId: string) => {
  const [row] = await db
    .select({ word: words.word })
    .from(matches)
    .innerJoin(words, eq(words.id, matches.answerWordId))
    .where(eq(matches.id, matchId));
  if (row === undefined) throw new Error('no match');
  return row.word;
};
const wrongFor = (answer: string, i = 0) => ALLOWED.filter((w) => w !== answer)[i] ?? 'ZZZ';
const guess = (s: Socket, matchId: string, word: string, clientGuessId = randomUUID()) =>
  send(s, 'match:guess', { matchId, guess: word, clientGuessId });

/** Starts a match on `t` and moves it past its countdown. */
async function startedMatch(t: Table): Promise<string> {
  const { matchId } = await ok(t.h, 'match:start', { roomId: t.room.id }, MatchStartAck);
  advance(3500);
  const started = next(t.g, 'match:started', MatchStartedEnvelope);
  await main.api.matches.activate(matchId);
  await started;
  return matchId;
}

// ---------------------------------------------------------------------------------------

describe('match:start', () => {
  it('needs the host, a full room and everyone ready', async () => {
    const [host, guest] = [await newPlayer(), await newPlayer()];
    const res = await post(
      host,
      '/v1/rooms',
      { gameId: GAME_ID },
      { 'Idempotency-Key': randomUUID() },
    );
    const room = RoomView.parse(res.body);
    const h = await connect(host);

    // The socket must have joined the room.
    expect(await send(h, 'match:start', { roomId: room.id })).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    await send(h, 'room:join', { roomId: room.id });
    expect(await send(h, 'match:start', { roomId: room.id })).toEqual({
      ok: false,
      error: { code: 'CONFLICT' },
    });

    await post(guest, '/v1/rooms/join', { code: room.code });
    const g = await connect(guest);
    await send(g, 'room:join', { roomId: room.id });
    expect(await send(g, 'match:start', { roomId: room.id })).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    await send(h, 'room:ready', { ready: true });
    // Guest not ready yet.
    expect(await send(h, 'match:start', { roomId: room.id })).toEqual({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    await send(g, 'room:ready', { ready: true });

    const countdown = next(g, 'match:countdown', MatchCountdownEnvelope);
    const inMatch = next(
      g,
      'room:state',
      RoomStateEnvelope,
      (e) => e.payload.status === 'in_match',
    );
    const ack = await ok(h, 'match:start', { roomId: room.id }, MatchStartAck);
    const c = await countdown;
    expect(c).toMatchObject({ type: 'match:countdown', roomId: room.id, matchId: ack.matchId });
    expect(c.payload.startsAt).toBe(ack.startsAt);
    expect(new Date(ack.startsAt).getTime() - clock.getTime()).toBe(3000);
    const state = await inMatch;
    expect(state.payload.currentMatchId).toBe(ack.matchId);
    // Ready flags reset for the next match.
    expect(state.payload.members.every((m) => !m.ready)).toBe(true);
    expect(armed).toEqual(
      expect.arrayContaining([
        { kind: 'start', matchId: ack.matchId },
        { kind: 'deadline', matchId: ack.matchId },
      ]),
    );

    // One running match per room.
    expect(await send(h, 'match:start', { roomId: room.id })).toEqual({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    // Guessing during the countdown is refused.
    expect(await guess(h, ack.matchId, 'ZZZ')).toEqual({ ok: false, error: { code: 'CONFLICT' } });
  });
});

describe('a match', () => {
  it('runs to the deadline: private feedback, letter-free progress, ranking, answer at the end', async () => {
    const t = await table();
    const matchId = await startedMatch(t);
    const answer = await answerOf(matchId);
    const wrong = wrongFor(answer);

    // The guesser gets feedback; the opponent only attempt counts.
    const progress = next(t.h, 'match:progress', MatchProgressEnvelope);
    const guestNeverSeesResults = quietFor(t.h, 'match:guess_result', 800);
    const id = randomUUID();
    const first = await guess(t.g, matchId, wrong, id);
    expect(first.ok).toBe(true);
    const result = MatchGuessResultPayload.parse(first.ok ? first.data : null);
    expect(result).toMatchObject({ attemptNo: 1, status: 'active' });
    const p = await progress;
    expect(Object.keys(p.payload).sort()).toEqual(['attemptsUsed', 'playerHandle', 'status']);
    expect(p.payload).toEqual({ playerHandle: t.guest.handle, attemptsUsed: 1, status: 'active' });
    expect(JSON.stringify(p)).not.toContain(wrong);
    expect(await guestNeverSeesResults).toEqual([]);

    // A repeated clientGuessId replays without a new attempt or event.
    const replayQuiet = quietFor(t.h, 'match:progress', 500);
    expect(await guess(t.g, matchId, wrong, id)).toEqual(first);
    expect(await replayQuiet).toEqual([]);

    // Invalid words cost nothing.
    expect(await guess(t.g, matchId, 'QQQ')).toMatchObject({ ok: false });

    // Mid-match: no answer, no result, opponents without letters.
    const mid = MatchView.parse((await get(t.host, `/v1/matches/${matchId}`)).body);
    expect(mid).toMatchObject({ status: 'active', wordLength: WORD_LENGTH });
    expect(mid.answer).toBeUndefined();
    expect(mid.result).toBeUndefined();
    expect(JSON.stringify(mid)).not.toContain(answer);
    // Outsiders and match sessions over REST: not found.
    const outsider = await newPlayer();
    expect((await get(outsider, `/v1/matches/${matchId}`)).status).toBe(404);
    const [session] = await db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(eq(gameSessions.matchId, matchId))
      .limit(1);
    expect((await get(t.guest, `/v1/sessions/${String(session?.id)}`)).status).toBe(404);
    const active = await get(t.guest, '/v1/sessions/active');
    expect(JSON.stringify(active.body)).not.toContain(String(session?.id));

    // The host solves; the guest is still playing, so the match goes on.
    const solved = await guess(t.h, matchId, answer);
    expect(solved).toMatchObject({ ok: true, data: { attemptNo: 1, status: 'solved' } });
    expect(MatchView.parse((await get(t.host, `/v1/matches/${matchId}`)).body).status).toBe(
      'active',
    );

    // Deadline: the guest fails; everyone gets the result and the answer.
    advance(300_000);
    const ended = next(t.g, 'match:ended', MatchEndedEnvelope);
    const reopened = next(t.g, 'room:state', RoomStateEnvelope, (e) => e.payload.status === 'open');
    await main.api.matches.expire(matchId);
    const e = await ended;
    expect(e.payload.answer).toBe(answer);
    expect(e.payload.result).toEqual([
      expect.objectContaining({ handle: t.host.handle, rank: 1, attempts: 1, status: 'solved' }),
      expect.objectContaining({ handle: t.guest.handle, rank: 2, attempts: 1, status: 'failed' }),
    ]);
    await reopened;
    // A second deadline job finds nothing to do.
    await main.api.matches.expire(matchId);

    const done = MatchView.parse((await get(t.guest, `/v1/matches/${matchId}`)).body);
    expect(done).toMatchObject({ status: 'completed', answer });
    expect(done.result).toHaveLength(2);
    // The event log never stores the answer.
    const log = await db
      .select({ type: matchEvents.type, payload: matchEvents.payload })
      .from(matchEvents)
      .where(eq(matchEvents.matchId, matchId));
    expect(log.map((l) => l.type)).toContain('ended');
    expect(JSON.stringify(log)).not.toContain(`"${answer}"`);
    // Guesses after the end.
    expect(await guess(t.g, matchId, wrong)).toEqual({
      ok: false,
      error: { code: 'SESSION_FINISHED' },
    });
    expect(await guess(t.g, matchId, wrong, id)).toEqual(first);
  });

  it('ends as soon as everyone has finished, and a rematch picks a new word', async () => {
    const t = await table();
    const matchId = await startedMatch(t);
    const answer = await answerOf(matchId);
    await guess(t.g, matchId, wrongFor(answer));
    const ended = next(t.h, 'match:ended', MatchEndedEnvelope);
    await guess(t.g, matchId, answer);
    await guess(t.h, matchId, answer);
    const e = await ended;
    // Fewer attempts wins.
    expect(e.payload.result.map((r) => [r.handle, r.rank])).toEqual([
      [t.host.handle, 1],
      [t.guest.handle, 2],
    ]);

    for (const s of [t.h, t.g])
      expect((await send(s, 'room:ready', { ready: true })).ok).toBe(true);
    const rematch = await startedMatch(t);
    expect(rematch).not.toBe(matchId);
    expect(await answerOf(rematch)).not.toBe(answer);
  });

  it('a player who runs out of attempts fails', async () => {
    const t = await table();
    const matchId = await startedMatch(t);
    const answer = await answerOf(matchId);
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) await guess(t.g, matchId, wrongFor(answer, i));
    const last = await guess(t.g, matchId, wrongFor(answer, MAX_ATTEMPTS - 1));
    expect(last).toMatchObject({ ok: true, data: { attemptNo: MAX_ATTEMPTS, status: 'failed' } });
  });
});

describe('forfeits', () => {
  it('leaving the room during a match forfeits; the other player plays on', async () => {
    const t = await table();
    const matchId = await startedMatch(t);
    const progress = next(
      t.h,
      'match:progress',
      MatchProgressEnvelope,
      (e) => e.payload.status === 'forfeited',
    );
    expect((await post(t.guest, `/v1/rooms/${t.room.id}/leave`)).status).toBe(204);
    expect((await progress).payload.playerHandle).toBe(t.guest.handle);

    const ended = next(t.h, 'match:ended', MatchEndedEnvelope);
    await guess(t.h, matchId, await answerOf(matchId));
    const e = await ended;
    expect(e.payload.result).toEqual([
      expect.objectContaining({ handle: t.host.handle, rank: 1, status: 'solved' }),
      expect.objectContaining({ handle: t.guest.handle, rank: 2, status: 'forfeited' }),
    ]);
  });

  it('a disconnect forfeits after the grace period unless the player is back', async () => {
    const t = await table();
    const matchId = await startedMatch(t);

    // Back in time: no forfeit.
    t.g.disconnect();
    await expect
      .poll(() => armed.some((a) => a.kind === 'grace' && a.playerId === t.guest.id))
      .toBe(true);
    const back = await connect(t.guest);
    await send(back, 'room:join', { roomId: t.room.id });
    await main.api.matches.graceExpired(matchId, t.guest.id);
    const [still] = await db
      .select({ status: matchPlayers.status })
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, matchId), eq(matchPlayers.playerId, t.guest.id)));
    expect(still?.status).toBe('active');

    // Gone for good.
    back.disconnect();
    await new Promise((r) => setTimeout(r, 300));
    const forfeit = next(
      t.h,
      'match:progress',
      MatchProgressEnvelope,
      (e) => e.payload.status === 'forfeited',
    );
    await main.api.matches.graceExpired(matchId, t.guest.id);
    expect((await forfeit).payload.playerHandle).toBe(t.guest.handle);
  });
});

describe('timers', () => {
  it('the sweep applies a start whose job was lost', async () => {
    const t = await table();
    const { matchId } = await ok(t.h, 'match:start', { roomId: t.room.id }, MatchStartAck);
    advance(3500);
    const started = next(t.g, 'match:started', MatchStartedEnvelope, (e) => e.matchId === matchId);
    expect(await main.api.matches.sweep()).toBeGreaterThanOrEqual(1);
    await started;
    // A read applies a due deadline too.
    advance(300_000);
    const view = MatchView.parse((await get(t.host, `/v1/matches/${matchId}`)).body);
    expect(view.status).toBe('completed');
  });

  it('BullMQ delayed jobs start the match', async () => {
    const cfg = env({ MATCH_COUNTDOWN_SECONDS: '1' });
    const real = await startNode(cfg, { fakeClock: false });
    const worker = startMatchWorker({
      connection: { url: cfg.REDIS_URL, maxRetriesPerRequest: null },
      matches: real.api.matches,
      logger,
    });
    try {
      const t = await table(real);
      const started = next(t.g, 'match:started', MatchStartedEnvelope, () => true, 10_000);
      const { matchId } = await ok(t.h, 'match:start', { roomId: t.room.id }, MatchStartAck);
      expect((await started).matchId).toBe(matchId);
    } finally {
      await worker.close();
    }
  });
});
