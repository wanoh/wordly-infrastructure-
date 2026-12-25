/**
 * M4-4 / Backend PRD §15 item 6: two API processes and a worker process (the real
 * `src/server.ts`) on one Postgres and one Redis, driven by scripted clients built on
 * `@wordplay/api-client`'s `PlayClient` (the same ordering and resync logic the apps use).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { PlayClient, type PlayEvent } from '@wordplay/api-client';
import { AuthSessionResponse, MatchStartAck, RoomView } from '@wordplay/schemas';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { io as connectClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.ts';
import { games, matches, players, words } from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { importWordList } from '../../src/modules/games/word-list.service.ts';
import { testEnv } from '../helpers/env.ts';

const BACKEND_DIR = fileURLToPath(new URL('../..', import.meta.url));
const ORIGIN = 'http://localhost:3000';
/**
 * 10-letter words are used by no other test file, so this file owns the en:10 word set
 * (games.test.ts relies on en:9 having no published list).
 */
const WORD_LENGTH = 10;
const GAME_ID = `n_${randomBytes(4).toString('hex')}`;
const DURATION_S = 60;
const GRACE_S = 10;
/** The guest's socket is down this long (well inside the grace period). */
const OFFLINE_MS = 4000;
const BOOT_TIMEOUT_MS = 600_000;

function makeWords(count: number, offset: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    let n = i + offset;
    let w = '';
    for (let k = 0; k < WORD_LENGTH; k++) {
      w = String.fromCharCode(65 + (n % 26)) + w;
      n = Math.floor(n / 26);
    }
    return w;
  });
}
const ANSWERS = makeWords(6, 7_000_000);
const ALLOWED = makeWords(10, 9_000_000);

/**
 * Its own database and Redis DB index in the shared containers: other test files sweep
 * rooms and matches with fake clocks ahead of real time, which would end this file's
 * real-clock matches early (and its processes' jobs would reach theirs).
 */
const ISOLATED_DB = `wp_multinode_${randomBytes(4).toString('hex')}`;
const databaseUrl = (() => {
  const url = new URL(inject('databaseUrl'));
  url.pathname = `/${ISOLATED_DB}`;
  return url.toString();
})();
const redisUrl = `${inject('redisUrl').replace(/\/$/u, '')}/1`;
// The pool connects lazily, after beforeAll has created the database.
const { pool, db } = createDatabase(databaseUrl);
const redis = createRedis(redisUrl);

// ---------------------------------------------------------------------------------------
// Processes

interface Proc {
  name: string;
  child: ChildProcess;
  logs: string[];
  exited: boolean;
  url?: string;
}
const procs: Proc[] = [];

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

function startProcess(name: string, env: Record<string, string | undefined>): Proc {
  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/server.ts'],
    // Only what the process needs: never the developer's own .env or shell variables.
    { cwd: BACKEND_DIR, env: { PATH: process.env['PATH'] ?? '', ...env }, stdio: 'pipe' },
  );
  const proc: Proc = { name, child, logs: [], exited: false };
  const collect = (chunk: Buffer) => proc.logs.push(...chunk.toString('utf8').split('\n'));
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.once('exit', () => {
    proc.exited = true;
  });
  procs.push(proc);
  return proc;
}

const tail = (p: Proc) => `${p.name}:\n${p.logs.slice(-30).join('\n')}`;

async function until<T>(
  label: string,
  check: () => T | undefined | false | Promise<T | undefined | false>,
  timeoutMs: number,
  everyMs = 200,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

async function bootApi(name: string): Promise<Proc> {
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const proc = startProcess(name, { ...env('api'), PORT: String(port), PUBLIC_API_ORIGIN: url });
  proc.url = url;
  await until(
    `${name} ready`,
    async () => {
      if (proc.exited) throw new Error(`${name} exited during boot\n${tail(proc)}`);
      const res = await fetch(`${url}/health/ready`).catch(() => null);
      return res?.status === 200;
    },
    BOOT_TIMEOUT_MS,
    500,
  );
  return proc;
}

async function bootWorker(): Promise<Proc> {
  const proc = startProcess('worker', env('worker'));
  await until(
    'worker ready',
    () => {
      if (proc.exited) throw new Error(`worker exited during boot\n${tail(proc)}`);
      return proc.logs.some((l) => l.includes('"msg":"jobs started"'));
    },
    BOOT_TIMEOUT_MS,
    500,
  );
  return proc;
}

function env(processType: 'api' | 'worker') {
  return testEnv({
    PROCESS_TYPE: processType,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    LOG_LEVEL: 'info',
    WORKER_IN_API: 'false',
    MATCH_DURATION_SECONDS: String(DURATION_S),
    MATCH_COUNTDOWN_SECONDS: '2',
    MATCH_DISCONNECT_GRACE_SECONDS: String(GRACE_S),
    // The BullMQ jobs must do the work here, not the backup sweep.
    MATCH_SWEEP_SECONDS: '3600',
  });
}

let nodeA: Proc;
let nodeB: Proc;
let worker: Proc;
const urlOf = (p: Proc) => p.url ?? '';

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: inject('databaseUrl') });
  await admin.connect();
  try {
    await admin.query(`create database "${ISOLATED_DB}"`);
  } finally {
    await admin.end();
  }
  await runMigrations(databaseUrl);
  await redis.connect();
  await seedPlans(db);
  // The processes load word sets at boot, so the game and its lists come first.
  await db.insert(games).values({
    id: GAME_ID,
    name: 'Multi-node test',
    wordLength: WORD_LENGTH,
    maxAttempts: 6,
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
  [nodeA, nodeB, worker] = await Promise.all([bootApi('api-a'), bootApi('api-b'), bootWorker()]);
}, BOOT_TIMEOUT_MS * 1.1);

afterAll(async () => {
  for (const b of bots) {
    b.client.close();
    b.socket.disconnect();
  }
  await Promise.all(
    procs.map(
      (p) =>
        new Promise<void>((resolve) => {
          if (p.exited) {
            resolve();
            return;
          }
          const kill = setTimeout(() => p.child.kill('SIGKILL'), 15_000);
          p.child.once('exit', () => {
            clearTimeout(kill);
            resolve();
          });
          p.child.kill('SIGTERM');
        }),
    ),
  );
  await Promise.allSettled([pool.end(), redis.quit()]);
}, 60_000);

// ---------------------------------------------------------------------------------------
// Scripted clients

interface Player {
  id: string;
  handle: string;
  cookie: string;
  csrf: string;
}

async function newPlayer(on: Proc): Promise<Player> {
  const res = await request(urlOf(on))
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

const post = (
  on: Proc,
  p: Player,
  path: string,
  body: object,
  headers: Record<string, string> = {},
) => {
  const req = request(urlOf(on))
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req.send(body);
};

interface Bot {
  name: string;
  player: Player;
  socket: Socket;
  client: PlayClient;
  events: PlayEvent[];
  errors: unknown[];
}
const bots: Bot[] = [];

/** A player's app: a socket to one node with Socket.IO's own reconnection, and PlayClient. */
async function bot(name: string, player: Player, on: Proc): Promise<Bot> {
  const socket = connectClient(`${urlOf(on)}/play`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: true,
    reconnectionDelay: OFFLINE_MS,
    reconnectionDelayMax: OFFLINE_MS,
    randomizationFactor: 0,
    extraHeaders: { origin: ORIGIN, cookie: player.cookie },
  });
  const events: PlayEvent[] = [];
  const errors: unknown[] = [];
  const client = new PlayClient({
    socket,
    onEvent: (e) => events.push(e),
    onError: (e) => errors.push(e),
    ackTimeoutMs: 30_000,
  });
  await until(`${name} connected`, () => socket.connected, 60_000, 50);
  const b = { name, player, socket, client, events, errors };
  bots.push(b);
  return b;
}

/** The first event at or after `from` matching `match`. */
function waitEvent<T extends PlayEvent['type']>(
  b: Bot,
  type: T,
  match: (e: Extract<PlayEvent, { type: T }>) => boolean = () => true,
  options: { from?: number; timeoutMs?: number } = {},
): Promise<Extract<PlayEvent, { type: T }>> {
  return until(
    `${b.name}: ${type}`,
    () =>
      b.events
        .slice(options.from ?? 0)
        .find((e): e is Extract<PlayEvent, { type: T }> => e.type === type && match(e as never)),
    options.timeoutMs ?? 60_000,
    50,
  );
}

async function room(host: Player, guest: Player, hostOn: Proc, guestOn: Proc) {
  const res = await post(
    hostOn,
    host,
    '/v1/rooms',
    { gameId: GAME_ID },
    {
      'Idempotency-Key': randomUUID(),
    },
  );
  expect(res.status).toBe(201);
  const view = RoomView.parse(res.body);
  expect((await post(guestOn, guest, '/v1/rooms/join', { code: view.code })).status).toBe(200);
  return view;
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

/** Match seqs a client applied, in order; guess_result and progress may share one. */
const appliedSeqs = (b: Bot, matchId: string) =>
  b.events.flatMap((e) =>
    e.type === 'match:snapshot'
      ? e.view.id === matchId
        ? [e.view.seq]
        : []
      : e.type.startsWith('match:') && 'envelope' in e && e.envelope.matchId === matchId
        ? [e.envelope.seq]
        : [],
  );

// ---------------------------------------------------------------------------------------

describe('two API processes and a worker', () => {
  it.concurrent(
    'complete a match across nodes through a dropped connection and a reload',
    async () => {
      const [hostP, guestP] = await Promise.all([newPlayer(nodeA), newPlayer(nodeB)]);
      const r = await room(hostP, guestP, nodeA, nodeB);
      let host = await bot('host@A', hostP, nodeA);
      const guest = await bot('guest@B', guestP, nodeB);
      await host.client.joinRoom(r.id);
      await guest.client.joinRoom(r.id);
      await host.client.setReady(true);
      await guest.client.setReady(true);

      const { matchId } = MatchStartAck.parse(await host.client.startMatch());
      // The countdown ends through the worker's BullMQ start job.
      await Promise.all([waitEvent(host, 'match:started'), waitEvent(guest, 'match:started')]);
      const answer = await answerOf(matchId);
      const wrong = ALLOWED.filter((w) => w !== answer);

      // Guest guesses on B; the host on A sees letter-free progress.
      const g1 = randomUUID();
      const first = await guest.client.guess(matchId, wrong[0] ?? '', g1);
      expect(first).toMatchObject({ attemptNo: 1, status: 'active' });
      const seen = await waitEvent(
        host,
        'match:progress',
        (e) => e.envelope.payload.playerHandle === guestP.handle,
      );
      expect(seen.envelope.payload).toEqual({
        playerHandle: guestP.handle,
        attemptsUsed: 1,
        status: 'active',
      });
      // A retried clientGuessId is answered from the first result.
      expect(await guest.client.guess(matchId, wrong[0] ?? '', g1)).toEqual(first);

      // The guest's connection drops; the host keeps playing meanwhile.
      const offlineAt = Date.now();
      const mark = guest.events.length;
      guest.socket.io.engine.close();
      await until('guest offline', () => !guest.socket.connected, 30_000, 20);
      const h1 = randomUUID();
      const hostFirst = await host.client.guess(matchId, wrong[1] ?? '', h1);
      await host.client.guess(matchId, wrong[2] ?? '', randomUUID());

      // Socket.IO reconnects to B; PlayClient re-joins and resyncs by itself.
      const snap = await waitEvent(guest, 'match:snapshot', () => true, { from: mark });
      expect(Date.now() - offlineAt).toBeGreaterThanOrEqual(OFFLINE_MS - 500);
      expect(snap.view).toMatchObject({ id: matchId, status: 'active' });
      expect(snap.view.me.status).toBe('active');
      expect(snap.view.me.guesses).toHaveLength(1);
      expect(snap.view.players.find((p) => p.handle === hostP.handle)?.attemptsUsed).toBe(2);
      expect(snap.view.answer).toBeUndefined();

      // The host reloads onto node B: a fresh client finds the match from the room.
      const reloaded = await bot('host@B', hostP, nodeB);
      const join = await reloaded.client.joinRoom(r.id);
      expect(join.room.currentMatchId).toBe(matchId);
      const hostSnap = await waitEvent(reloaded, 'match:snapshot');
      expect(hostSnap.view.me.guesses).toHaveLength(2);
      host.client.close();
      host.socket.disconnect();
      host = reloaded;
      // Same clientGuessId, other node: same answer, no new attempt.
      expect(await host.client.guess(matchId, wrong[1] ?? '', h1)).toEqual(hostFirst);

      // The worker's grace job runs after the guest came back: no forfeit.
      const graceJob = `bull:matches:grace_${matchId}_${guestP.id}`;
      await until(
        'grace job processed',
        async () =>
          Date.now() > offlineAt + GRACE_S * 1000 &&
          (await redis.exists(graceJob)) === 0 &&
          (await redis.zscore('bull:matches:delayed', `grace_${matchId}_${guestP.id}`)) === null,
        GRACE_S * 1000 + 60_000,
        500,
      );
      expect((await guest.client.resync(matchId)).me.status).toBe('active');

      // Both solve: fewer attempts ranks first; everyone gets the answer.
      const endedFrom = { host: host.events.length, guest: guest.events.length };
      expect(await guest.client.guess(matchId, answer, randomUUID())).toMatchObject({
        attemptNo: 2,
        status: 'solved',
      });
      expect(await host.client.guess(matchId, answer, randomUUID())).toMatchObject({
        attemptNo: 3,
        status: 'solved',
      });
      const [hostEnd, guestEnd] = await Promise.all([
        waitEvent(host, 'match:ended', () => true, { from: endedFrom.host }),
        waitEvent(guest, 'match:ended', () => true, { from: endedFrom.guest }),
      ]);
      expect(hostEnd.envelope).toEqual(guestEnd.envelope);
      expect(guestEnd.envelope.payload.answer).toBe(answer);
      expect(guestEnd.envelope.payload.result.map((x) => [x.handle, x.rank, x.status])).toEqual([
        [guestP.handle, 1, 'solved'],
        [hostP.handle, 2, 'solved'],
      ]);

      // Every client applied seqs in order and the ones on B saw no gap after the snapshot.
      for (const b of [host, guest]) {
        const seqs = appliedSeqs(b, matchId);
        expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
        expect(seqs.at(-1)).toBe(guestEnd.envelope.seq);
      }
      expect(host.client.stats.gaps).toBe(0);
      expect([...host.errors, ...guest.errors]).toEqual([]);

      // An old event delivered again (a late duplicate) is ignored.
      const started = guest.events.find((e) => e.type === 'match:started');
      const before = guest.events.length;
      const stale = guest.client.stats.stale;
      for (const l of guest.socket.listeners('match:started')) {
        (l as (p: unknown) => void)(started?.type === 'match:started' ? started.envelope : null);
      }
      expect(guest.events.length).toBe(before);
      expect(guest.client.stats.stale).toBe(stale + 1);

      // No process died along the way, and the answer never reached a log line.
      for (const p of [nodeA, nodeB, worker]) expect(p.exited, tail(p)).toBe(false);
      for (const p of procs) expect(p.logs.join('\n')).not.toContain(answer);
    },
    300_000,
  );

  it.concurrent(
    'the deadline job ends the match when both players stall',
    async () => {
      const [hostP, guestP] = await Promise.all([newPlayer(nodeB), newPlayer(nodeA)]);
      const r = await room(hostP, guestP, nodeB, nodeA);
      const host = await bot('idle-host@B', hostP, nodeB);
      const guest = await bot('idle-guest@A', guestP, nodeA);
      await host.client.joinRoom(r.id);
      await guest.client.joinRoom(r.id);
      await host.client.setReady(true);
      await guest.client.setReady(true);
      const { matchId } = MatchStartAck.parse(await host.client.startMatch());
      const started = await waitEvent(guest, 'match:started');
      const deadline = new Date(started.envelope.payload.deadlineAt).getTime();

      const [hostEnd, guestEnd] = await Promise.all([
        waitEvent(host, 'match:ended', () => true, { timeoutMs: DURATION_S * 1000 + 90_000 }),
        waitEvent(guest, 'match:ended', () => true, { timeoutMs: DURATION_S * 1000 + 90_000 }),
      ]);
      // Not before the deadline (the job may run a little early and then waits).
      expect(new Date(guestEnd.envelope.serverTime).getTime()).toBeGreaterThanOrEqual(deadline);
      expect(hostEnd.envelope.seq).toBe(guestEnd.envelope.seq);
      expect(guestEnd.envelope.matchId).toBe(matchId);
      // Nobody solved: both fail and share the rank.
      expect(guestEnd.envelope.payload.result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ handle: hostP.handle, rank: 1, status: 'failed', attempts: 0 }),
          expect.objectContaining({
            handle: guestP.handle,
            rank: 1,
            status: 'failed',
            attempts: 0,
          }),
        ]),
      );
      // The room is open again for a rematch.
      await waitEvent(host, 'room:state', (e) => e.envelope.payload.status === 'open');
      expect(host.client.stats.gaps + guest.client.stats.gaps).toBe(0);
    },
    300_000,
  );
});
