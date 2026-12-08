import { randomBytes, randomUUID } from 'node:crypto';
import {
  ActiveGameSessionsResponse,
  AuthSessionResponse,
  ErrorEnvelope,
  GameSessionView,
  GuessResponse,
  RecentResultsResponse,
  StatsView,
  TodayChallengeResponse,
} from '@wordplay/schemas';
import { and, eq, inArray } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  dailyChallenges,
  gameSessions,
  games,
  guesses,
  players,
  usageCounters,
  words,
} from '../../src/db/schema/index.ts';
import { pgErrorOf, PG_UNIQUE_VIOLATION } from '../../src/db/pg-error.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { addDays } from '../../src/modules/games/daily-time.ts';
import { generateSchedule } from '../../src/modules/games/schedule.service.ts';
import { importWordList } from '../../src/modules/games/word-list.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

const ORIGIN = 'http://localhost:3000';
/** Explorer `practice.daily_limit` from `seed:plans` (D-15). */
const PRACTICE_LIMIT = 10;
const config = loadConfig(
  testEnv({
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
  }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const wordSets = new WordSets(db);
let clock = new Date('2031-03-10T09:00:00Z');
const app = createApiApp({
  config,
  logger: pino({ level: 'silent' }),
  db,
  redis,
  wordSets,
  readiness: {},
  now: () => clock,
  rateLimiter: noLimits,
});

/** 4-letter words are used by no other test file, so this file owns the en:4 word set. */
const WORD_LENGTH = 4;
const GAME_ID = `s_${randomBytes(4).toString('hex')}`;
const FIRST_DATE = '2031-03-10';
const SCHEDULED_DAYS = 12;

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
const ANSWERS = makeWords(SCHEDULED_DAYS + 4, 1000);
const EXTRA_ALLOWED = makeWords(30, 5000);
const UNKNOWN_WORD = 'QQQQ';

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  await db.insert(games).values({
    id: GAME_ID,
    name: 'Session test',
    wordLength: WORD_LENGTH,
    maxAttempts: 6,
    modes: ['daily', 'practice'],
    minTier: 'explorer',
    config: { languages: ['en'] },
  });
  const common = {
    language: 'en' as const,
    wordLength: WORD_LENGTH,
    license: 'CC0-1.0',
    source: 'test',
  };
  await importWordList(db, {
    ...common,
    kind: 'answer',
    version: `a-${GAME_ID}`,
    content: ANSWERS.join('\n'),
    publish: true,
  });
  await importWordList(db, {
    ...common,
    kind: 'allowed',
    version: `w-${GAME_ID}`,
    content: EXTRA_ALLOWED.join('\n'),
    publish: true,
  });
  await generateSchedule(db, {
    gameId: GAME_ID,
    language: 'en',
    from: FIRST_DATE,
    days: SCHEDULED_DAYS,
  });
  await wordSets.load();
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error;

interface Player {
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
    id: row?.id ?? '',
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const get = (p: Player, path: string) => request(app).get(path).set('Cookie', p.cookie);
const post = (p: Player, path: string, body: object, headers: Record<string, string> = {}) => {
  const req = request(app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req.send(body);
};
const start = (p: Player, mode: 'daily' | 'practice', key: string = randomUUID()) =>
  post(p, '/v1/sessions', { gameId: GAME_ID, mode }, { 'Idempotency-Key': key });
const guess = (p: Player, sessionId: string, word: string, clientGuessId = randomUUID()) =>
  post(p, `/v1/sessions/${sessionId}/guesses`, { guess: word, clientGuessId });

async function answerOf(sessionId: string): Promise<string> {
  const [row] = await db
    .select({ word: words.word })
    .from(gameSessions)
    .innerJoin(words, eq(words.id, gameSessions.answerWordId))
    .where(eq(gameSessions.id, sessionId));
  return row?.word ?? '';
}

/** Allowed words that are not `answer`. */
const wrongWords = (answer: string, n: number) =>
  EXTRA_ALLOWED.filter((w) => w !== answer).slice(0, n);

/** Acceptance 3: a response before the end must not contain the answer anywhere. */
function expectNoAnswer(body: unknown, answer: string) {
  expect(answer).toMatch(/^[A-Z]{4}$/);
  expect(JSON.stringify(body).toUpperCase()).not.toContain(answer);
}

async function startDaily(p: Player) {
  const res = await start(p, 'daily');
  expect([200, 201]).toContain(res.status);
  const view = GameSessionView.parse(res.body);
  return { view, answer: await answerOf(view.id) };
}

async function winDaily(p: Player, attempts = 1) {
  const { view, answer } = await startDaily(p);
  for (const w of wrongWords(answer, attempts - 1)) {
    expect((await guess(p, view.id, w)).status).toBe(200);
  }
  const res = await guess(p, view.id, answer.toLowerCase());
  expect(res.status).toBe(200);
  return GuessResponse.parse(res.body);
}

// ---------------------------------------------------------------------------------------

describe('POST /v1/sessions: guards', () => {
  it('needs a session, CSRF, origin and an Idempotency-Key', async () => {
    const p = await newPlayer();
    const body = { gameId: GAME_ID, mode: 'daily' };
    expect((await request(app).post('/v1/sessions').set('Origin', ORIGIN).send(body)).status).toBe(
      401,
    );
    const noCsrf = await request(app)
      .post('/v1/sessions')
      .set('Origin', ORIGIN)
      .set('Cookie', p.cookie)
      .set('Idempotency-Key', randomUUID())
      .send(body);
    expect(noCsrf.status).toBe(403);
    const noKey = await post(p, '/v1/sessions', body);
    expect(noKey.status).toBe(400);
    expect(errorOf(noKey).code).toBe('VALIDATION_FAILED');
    const badKey = await post(p, '/v1/sessions', body, { 'Idempotency-Key': 'nope' });
    expect(badKey.status).toBe(400);
  });

  it('refuses match mode, unknown games and unoffered languages', async () => {
    const p = await newPlayer();
    const h = { 'Idempotency-Key': randomUUID() };
    expect((await post(p, '/v1/sessions', { gameId: GAME_ID, mode: 'match' }, h)).status).toBe(400);
    const unknown = await post(
      p,
      '/v1/sessions',
      { gameId: 'nope_game', mode: 'daily' },
      { 'Idempotency-Key': randomUUID() },
    );
    expect(unknown.status).toBe(404);
    const lang = await post(
      p,
      '/v1/sessions',
      { gameId: GAME_ID, mode: 'daily', language: 'fr' },
      { 'Idempotency-Key': randomUUID() },
    );
    expect(lang.status).toBe(404);
  });
});

describe('daily sessions (acceptance 5)', () => {
  it('creates once, then returns the existing session; never the answer while active', async () => {
    const p = await newPlayer();
    const first = await start(p, 'daily');
    expect(first.status).toBe(201);
    expect(first.headers['cache-control']).toBe('private, no-store');
    const view = GameSessionView.parse(first.body);
    expect(view).toMatchObject({
      gameId: GAME_ID,
      mode: 'daily',
      language: 'en',
      puzzleDate: FIRST_DATE,
      wordLength: 4,
      maxAttempts: 6,
      status: 'active',
      guesses: [],
      attemptsLeft: 6,
      expiresAt: '2031-03-11T00:00:00.000Z',
    });
    expect(view).not.toHaveProperty('answer');
    expectNoAnswer(first.body, await answerOf(view.id));

    const again = await start(p, 'daily');
    expect(again.status).toBe(200);
    expect(GameSessionView.parse(again.body).id).toBe(view.id);
  });

  it('8 concurrent starts with different keys → one session row, same id everywhere', async () => {
    const p = await newPlayer();
    const results = await Promise.all(Array.from({ length: 8 }, () => start(p, 'daily')));
    const ids = results.map((r) => GameSessionView.parse(r.body).id);
    expect(new Set(ids).size).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const rows = await db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(and(eq(gameSessions.playerId, p.id), eq(gameSessions.mode, 'daily')));
    expect(rows).toHaveLength(1);
  });

  it('the database itself rejects a second daily row for the same challenge', async () => {
    const p = await newPlayer();
    const { view } = await startDaily(p);
    const [row] = await db.select().from(gameSessions).where(eq(gameSessions.id, view.id));
    if (row === undefined) throw new Error('missing row');
    // A fresh id; same player and challenge.
    const copy = { ...row, id: randomUUID() };
    const err: unknown = await db
      .insert(gameSessions)
      .values(copy)
      .then(() => undefined)
      .catch((e: unknown) => e);
    expect(pgErrorOf(err)).toMatchObject({
      code: PG_UNIQUE_VIOLATION,
      constraint: 'game_sessions_daily_key',
    });
  });
});

describe('Idempotency-Key', () => {
  it('same key + same body replays the first response; different body → 409', async () => {
    const p = await newPlayer();
    const key = randomUUID();
    const first = await start(p, 'daily', key);
    const replay = await start(p, 'daily', key);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
    const conflict = await start(p, 'practice', key);
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict).code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('concurrent requests with one key run once', async () => {
    const p = await newPlayer();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 6 }, () => start(p, 'practice', key)));
    expect(results.map((r) => r.status)).toEqual(Array.from({ length: 6 }, () => 201));
    expect(new Set(results.map((r) => GameSessionView.parse(r.body).id)).size).toBe(1);
    const [counter] = await db
      .select({ count: usageCounters.count })
      .from(usageCounters)
      .where(eq(usageCounters.playerId, p.id));
    expect(counter?.count).toBe(1);
  });

  it('keys are per player', async () => {
    const [a, b] = [await newPlayer(), await newPlayer()];
    const key = randomUUID();
    const ra = GameSessionView.parse((await start(a, 'daily', key)).body);
    const rb = GameSessionView.parse((await start(b, 'daily', key)).body);
    expect(ra.id).not.toBe(rb.id);
  });
});

describe('guesses', () => {
  it('play to a win: feedback, refused guesses cost nothing, answer only at the end', async () => {
    const p = await newPlayer();
    const { view, answer } = await startDaily(p);
    const [w1, w2] = wrongWords(answer, 2) as [string, string];

    const r1 = await guess(p, view.id, w1.toLowerCase());
    expect(r1.status).toBe(200);
    expect(r1.headers['cache-control']).toBe('private, no-store');
    const g1 = GuessResponse.parse(r1.body);
    expect(g1).toMatchObject({ attemptNo: 1, status: 'active', attemptsLeft: 5 });
    expect(g1.feedback).toMatch(/^[CPA]{4}$/);
    expectNoAnswer(r1.body, answer);

    const unknown = await guess(p, view.id, UNKNOWN_WORD);
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown).code).toBe('NOT_IN_WORD_LIST');
    const short = await guess(p, view.id, 'abc');
    expect(short.status).toBe(422);
    expect(errorOf(short).code).toBe('INVALID_GUESS_LENGTH');
    const symbols = await guess(p, view.id, 'ab1d');
    expect(symbols.status).toBe(400);
    for (const res of [unknown, short, symbols]) expectNoAnswer(res.body, answer);

    const r2 = GuessResponse.parse((await guess(p, view.id, w2)).body);
    expect(r2).toMatchObject({ attemptNo: 2, attemptsLeft: 4 });

    const mid = await get(p, `/v1/sessions/${view.id}`);
    expect(GameSessionView.parse(mid.body).guesses.map((g) => g.attemptNo)).toEqual([1, 2]);
    expectNoAnswer(mid.body, answer);
    const active = await get(p, '/v1/sessions/active');
    expect(ActiveGameSessionsResponse.parse(active.body).sessions.map((s) => s.id)).toContain(
      view.id,
    );
    expectNoAnswer(active.body, answer);
    const today = await get(p, `/v1/challenges/today?gameId=${GAME_ID}`);
    expect(TodayChallengeResponse.parse(today.body).played).toBe(false);

    const win = GuessResponse.parse((await guess(p, view.id, answer)).body);
    expect(win).toMatchObject({
      attemptNo: 3,
      feedback: 'CCCC',
      status: 'won',
      attemptsLeft: 3,
      answer,
      stats: { gameId: GAME_ID, level: 'basic', played: 1, won: 1, currentStreak: 1, maxStreak: 1 },
    });

    const after = await guess(p, view.id, w1);
    expect(after.status).toBe(409);
    expect(errorOf(after).code).toBe('SESSION_FINISHED');

    const done = GameSessionView.parse((await get(p, `/v1/sessions/${view.id}`)).body);
    expect(done).toMatchObject({ status: 'won', answer, attemptsLeft: 3 });
    expect(done.endedAt).toBeDefined();
    const activeAfter = ActiveGameSessionsResponse.parse(
      (await get(p, '/v1/sessions/active')).body,
    );
    expect(activeAfter.sessions.map((s) => s.id)).not.toContain(view.id);
    const todayAfter = await get(p, `/v1/challenges/today?gameId=${GAME_ID}`);
    expect(TodayChallengeResponse.parse(todayAfter.body).played).toBe(true);
  });

  it('six misses → lost, answer revealed, streak reset', async () => {
    const p = await newPlayer();
    const { view, answer } = await startDaily(p);
    const misses = wrongWords(answer, 6);
    let last: GuessResponse | undefined;
    for (const [i, w] of misses.entries()) {
      const res = await guess(p, view.id, w);
      last = GuessResponse.parse(res.body);
      if (i < 5) expectNoAnswer(res.body, answer);
    }
    expect(last).toMatchObject({ attemptNo: 6, status: 'lost', attemptsLeft: 0, answer });
    expect(last?.stats).toMatchObject({ played: 1, won: 0, currentStreak: 0 });
  });

  it('a repeated clientGuessId returns the original result and stores one row (acceptance 4)', async () => {
    const p = await newPlayer();
    const { view, answer } = await startDaily(p);
    const [w1] = wrongWords(answer, 1) as [string];
    const id = randomUUID();
    const a = await guess(p, view.id, w1, id);
    const b = await guess(p, view.id, w1, id);
    expect(b.status).toBe(200);
    expect(b.body).toEqual(a.body);

    const winId = randomUUID();
    const win = await guess(p, view.id, answer, winId);
    const winReplay = await guess(p, view.id, answer, winId);
    expect(winReplay.status).toBe(200);
    expect(winReplay.body).toEqual(win.body);
    const rows = await db.select().from(guesses).where(eq(guesses.sessionId, view.id));
    expect(rows).toHaveLength(2);
  });

  it('concurrent guesses never share an attempt number (acceptance 4)', async () => {
    const p = await newPlayer();
    const { view, answer } = await startDaily(p);
    const words10 = wrongWords(answer, 10);
    const sameId = randomUUID();
    const results = await Promise.all([
      ...words10.map((w) => guess(p, view.id, w)),
      ...Array.from({ length: 4 }, () => guess(p, view.id, words10[0] ?? '', sameId)),
    ]);
    const ok = results.filter((r) => r.status === 200);
    const finished = results.filter((r) => r.status === 409);
    expect(ok.length + finished.length).toBe(results.length);
    for (const r of finished) expect(errorOf(r).code).toBe('SESSION_FINISHED');

    const rows = await db.select().from(guesses).where(eq(guesses.sessionId, view.id));
    expect(rows.map((r) => r.attemptNo).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.filter((r) => r.clientGuessId === sameId).length).toBeLessThanOrEqual(1);
    const [s] = await db.select().from(gameSessions).where(eq(gameSessions.id, view.id));
    expect(s).toMatchObject({ status: 'lost', attemptsUsed: 6 });
  });

  it("other players' sessions and malformed ids are 404", async () => {
    const [a, b] = [await newPlayer(), await newPlayer()];
    const { view } = await startDaily(a);
    expect((await get(b, `/v1/sessions/${view.id}`)).status).toBe(404);
    expect((await guess(b, view.id, EXTRA_ALLOWED[0] ?? '')).status).toBe(404);
    expect((await get(a, '/v1/sessions/not-a-uuid')).status).toBe(404);
  });
});

describe('practice', () => {
  it('resumes the open puzzle, then enforces the daily allowance', async () => {
    const p = await newPlayer();
    const first = await start(p, 'practice');
    expect(first.status).toBe(201);
    const view = GameSessionView.parse(first.body);
    expect(view).toMatchObject({ mode: 'practice', status: 'active' });
    expect(view).not.toHaveProperty('puzzleDate');
    expect(view).not.toHaveProperty('expiresAt');
    const resumed = await start(p, 'practice');
    expect(resumed.status).toBe(200);
    expect(GameSessionView.parse(resumed.body).id).toBe(view.id);

    let current = view.id;
    for (let i = 1; i <= PRACTICE_LIMIT; i++) {
      const answer = await answerOf(current);
      const win = GuessResponse.parse((await guess(p, current, answer)).body);
      expect(win.status).toBe('won');
      expect(win).not.toHaveProperty('stats');
      const next = await start(p, 'practice');
      if (i < PRACTICE_LIMIT) {
        expect(next.status).toBe(201);
        current = GameSessionView.parse(next.body).id;
      } else {
        expect(next.status).toBe(403);
        const err = errorOf(next);
        expect(err.code).toBe('LIMIT_REACHED');
        expect(err.details).toMatchObject({
          limit: PRACTICE_LIMIT,
          resetsAt: '2031-03-11T00:00:00.000Z',
        });
      }
    }
    // Practice never changes daily stats.
    const stats = StatsView.parse((await get(p, `/v1/stats/me?gameId=${GAME_ID}`)).body);
    expect(stats).toMatchObject({ played: 0, won: 0 });
  });

  it('never serves a word scheduled for yesterday through today+7', async () => {
    const today = FIRST_DATE;
    const excluded = await db
      .select({ word: words.word })
      .from(dailyChallenges)
      .innerJoin(words, eq(words.id, dailyChallenges.wordId))
      .where(
        and(
          eq(dailyChallenges.gameId, GAME_ID),
          inArray(
            dailyChallenges.puzzleDate,
            Array.from({ length: 9 }, (_, i) => addDays(today, i - 1)),
          ),
        ),
      );
    expect(excluded.length).toBeGreaterThanOrEqual(8);
    const banned = new Set(excluded.map((e) => e.word));
    for (let i = 0; i < 6; i++) {
      const p = await newPlayer();
      const view = GameSessionView.parse((await start(p, 'practice')).body);
      expect(banned.has(await answerOf(view.id))).toBe(false);
    }
  });
});

describe('expiry, streaks and stats (UTC days)', () => {
  it('a daily left open expires at reset: answer revealed, guesses refused, counted as played', async () => {
    clock = new Date('2031-03-10T23:00:00Z');
    const p = await newPlayer();
    const { view, answer } = await startDaily(p);
    clock = new Date('2031-03-11T00:00:01Z');
    try {
      const refused = await guess(p, view.id, wrongWords(answer, 1)[0] ?? '');
      expect(refused.status).toBe(409);
      expect(errorOf(refused).code).toBe('SESSION_FINISHED');
      const expired = GameSessionView.parse((await get(p, `/v1/sessions/${view.id}`)).body);
      expect(expired).toMatchObject({
        status: 'expired',
        answer,
        endedAt: '2031-03-11T00:00:00.000Z',
      });
      const stats = StatsView.parse((await get(p, `/v1/stats/me?gameId=${GAME_ID}`)).body);
      expect(stats).toMatchObject({ played: 1, won: 0, currentStreak: 0 });
    } finally {
      clock = new Date('2031-03-10T09:00:00Z');
    }
  });

  it('wins on consecutive dates build a streak; a skipped date breaks it at read time', async () => {
    const p = await newPlayer();
    try {
      clock = new Date('2031-03-12T08:00:00Z');
      expect((await winDaily(p, 2)).stats).toMatchObject({ currentStreak: 1 });
      clock = new Date('2031-03-13T20:00:00Z');
      expect((await winDaily(p, 3)).stats).toMatchObject({
        played: 2,
        won: 2,
        currentStreak: 2,
        maxStreak: 2,
        lastDailyDate: '2031-03-13',
      });

      clock = new Date('2031-03-14T12:00:00Z');
      const nextDay = StatsView.parse((await get(p, `/v1/stats/me?gameId=${GAME_ID}`)).body);
      expect(nextDay.currentStreak).toBe(2);
      expect(nextDay).not.toHaveProperty('guessDistribution');

      clock = new Date('2031-03-15T12:00:00Z');
      const broken = StatsView.parse((await get(p, `/v1/stats/me?gameId=${GAME_ID}`)).body);
      expect(broken).toMatchObject({ played: 2, won: 2, currentStreak: 0, maxStreak: 2 });
      expect((await winDaily(p, 1)).stats).toMatchObject({ currentStreak: 1, maxStreak: 2 });
    } finally {
      clock = new Date('2031-03-10T09:00:00Z');
    }
  });

  it('stats for a player with no games, and unknown games', async () => {
    const p = await newPlayer();
    const res = await get(p, `/v1/stats/me?gameId=${GAME_ID}`);
    expect(res.status).toBe(200);
    expect(StatsView.parse(res.body)).toEqual({
      gameId: GAME_ID,
      level: 'basic',
      played: 0,
      won: 0,
      currentStreak: 0,
      maxStreak: 0,
    });
    expect((await get(p, '/v1/stats/me?gameId=nope_game')).status).toBe(404);
    expect((await request(app).get(`/v1/stats/me?gameId=${GAME_ID}`)).status).toBe(401);
  });
});

describe('GET /v1/sessions/recent', () => {
  it('finished solo results, newest first, outcome only, within the history window', async () => {
    const p = await newPlayer();
    const other = await newPlayer();
    try {
      // A daily left open on day one expires at reset; a win the next day; a practice loss.
      clock = new Date('2031-03-16T08:00:00Z');
      const open = await startDaily(p);
      clock = new Date('2031-03-17T08:00:00Z');
      await winDaily(p, 2);
      clock = new Date('2031-03-17T09:00:00Z');
      const practice = GameSessionView.parse((await start(p, 'practice')).body);
      const practiceAnswer = await answerOf(practice.id);
      for (const w of wrongWords(practiceAnswer, 6)) {
        expect((await guess(p, practice.id, w)).status).toBe(200);
      }
      // An open practice puzzle is not a result.
      clock = new Date('2031-03-17T10:00:00Z');
      expect((await start(p, 'practice')).status).toBe(201);
      await winDaily(other, 1);

      const res = await get(p, '/v1/sessions/recent');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const { sessions } = RecentResultsResponse.parse(res.body);
      expect(sessions.map((s) => [s.mode, s.status, s.attemptsUsed])).toEqual([
        ['practice', 'lost', 6],
        ['daily', 'won', 2],
        ['daily', 'expired', 0],
      ]);
      expect(sessions[1]).toMatchObject({ puzzleDate: '2031-03-17', maxAttempts: 6 });
      expect(sessions[0]).not.toHaveProperty('puzzleDate');
      expect(sessions[2]).toMatchObject({
        id: open.view.id,
        endedAt: '2031-03-17T00:00:00.000Z',
      });
      const raw = JSON.stringify(res.body).toUpperCase();
      expect(raw).not.toContain(practiceAnswer);
      expect(raw).not.toContain(open.answer);
      expect(raw).not.toContain('GUESSES');

      const limited = RecentResultsResponse.parse(
        (await get(p, '/v1/sessions/recent?limit=1')).body,
      );
      expect(limited.sessions).toHaveLength(1);
      expect((await get(p, '/v1/sessions/recent?limit=0')).status).toBe(400);
      expect((await get(p, '/v1/sessions/recent?limit=21')).status).toBe(400);

      // Explorer `history.days` is 30 (D-15): older results drop out.
      clock = new Date('2031-04-16T07:00:00Z');
      const later = RecentResultsResponse.parse((await get(p, '/v1/sessions/recent')).body);
      expect(later.sessions.map((s) => s.status)).toEqual(['lost', 'won']);
    } finally {
      clock = new Date('2031-03-10T09:00:00Z');
    }
    expect((await request(app).get('/v1/sessions/recent')).status).toBe(401);
  });
});
