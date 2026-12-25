import { randomBytes, randomUUID } from 'node:crypto';
import { AuthSessionResponse, GameSessionView, GuessResponse } from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import {
  gameSessions,
  games,
  gemTransactions,
  matchPlayers,
  matches,
  players,
  rewardClaims,
  rewardRules,
  rooms,
  words,
} from '../../src/db/schema/index.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import { REWARD_RULE_SEEDS, seedRewards } from '../../src/db/seeds/rewards.ts';
import { pgErrorOf } from '../../src/db/pg-error.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { checkLedgerInvariant } from '../../src/modules/economy/ledger-invariant.ts';
import { LedgerService } from '../../src/modules/economy/ledger.service.ts';
import { RewardService } from '../../src/modules/economy/rewards.service.ts';
import { addDays } from '../../src/modules/games/daily-time.ts';
import { generateSchedule } from '../../src/modules/games/schedule.service.ts';
import { importWordList } from '../../src/modules/games/word-list.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

/**
 * Rewards (M5-2). Its own database: `reward_rules` apply to every game, so seeding them in
 * the shared database would change what other files' guesses return.
 */
const ISOLATED_DB = `wp_rewards_${randomBytes(4).toString('hex')}`;
const databaseUrl = (() => {
  const url = new URL(inject('databaseUrl'));
  url.pathname = `/${ISOLATED_DB}`;
  return url.toString();
})();
const config = loadConfig(testEnv({ DATABASE_URL: databaseUrl, REDIS_URL: inject('redisUrl') }));
const { pool, db } = createDatabase(databaseUrl);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const wordSets = new WordSets(db);
const ledger = new LedgerService(db);
const rewards = new RewardService({ ledger });

const ORIGIN = 'http://localhost:3000';
const GAME_ID = `w_${randomBytes(4).toString('hex')}`;
const FIRST_DATE = '2034-01-01';
const DAYS = 40;
let clock = new Date(`${FIRST_DATE}T09:00:00Z`);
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

function makeWords(count: number, offset: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    let n = i + offset;
    let w = '';
    for (let k = 0; k < 5; k++) {
      w = String.fromCharCode(65 + (n % 26)) + w;
      n = Math.floor(n / 26);
    }
    return w;
  });
}
const ANSWERS = makeWords(DAYS + 5, 100_000);
const ALLOWED = makeWords(20, 200_000);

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
  expect(await seedRewards(db)).toBe(REWARD_RULE_SEEDS.length);
  expect(await seedRewards(db)).toBe(0);
  await db.insert(games).values({
    id: GAME_ID,
    name: 'Rewards test',
    wordLength: 5,
    maxAttempts: 6,
    modes: ['daily', 'practice', 'match'],
    minTier: 'explorer',
    config: { languages: ['en'] },
  });
  const common = { language: 'en' as const, wordLength: 5, license: 'CC0-1.0', source: 'test' };
  await importWordList(db, {
    ...common,
    kind: 'answer',
    version: 'a1',
    content: ANSWERS.join('\n'),
    publish: true,
  });
  await importWordList(db, {
    ...common,
    kind: 'allowed',
    version: 'w1',
    content: ALLOWED.join('\n'),
    publish: true,
  });
  await generateSchedule(db, { gameId: GAME_ID, language: 'en', from: FIRST_DATE, days: DAYS });
  await wordSets.load();
});

afterAll(async () => {
  // Acceptance item 11 for this database too (the global teardown checks the shared one).
  if (pool.totalCount > 0) {
    expect((await checkLedgerInvariant(db)).discrepancies).toEqual([]);
  }
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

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

const post = (p: Player, path: string, body: object, headers: Record<string, string> = {}) => {
  const req = request(app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  for (const [k, v] of Object.entries(headers)) void req.set(k, v);
  return req.send(body);
};

const dayOf = (i: number) => addDays(FIRST_DATE, i);

/** Plays today's daily (at `clock`) and returns the guess response that ended it. */
async function playDaily(p: Player, win: boolean, clientGuessId = randomUUID()) {
  const res = await post(
    p,
    '/v1/sessions',
    { gameId: GAME_ID, mode: 'daily' },
    { 'Idempotency-Key': randomUUID() },
  );
  expect([200, 201]).toContain(res.status);
  const view = GameSessionView.parse(res.body);
  const [row] = await db
    .select({ word: words.word })
    .from(gameSessions)
    .innerJoin(words, eq(words.id, gameSessions.answerWordId))
    .where(eq(gameSessions.id, view.id));
  const answer = row?.word ?? '';
  const wrong = ALLOWED.filter((w) => w !== answer);
  if (!win) {
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await post(p, `/v1/sessions/${view.id}/guesses`, {
            guess: wrong[i],
            clientGuessId: randomUUID(),
          })
        ).status,
      ).toBe(200);
    }
  }
  const last = await post(p, `/v1/sessions/${view.id}/guesses`, {
    guess: win ? answer : wrong[5],
    clientGuessId,
  });
  expect(last.status).toBe(200);
  return { sessionId: view.id, response: GuessResponse.parse(last.body) };
}

const keysOf = (r: GuessResponse) => (r.rewards ?? []).map((g) => g.ruleKey);

describe('daily rewards', () => {
  it(
    'pays completion once a day, streak milestones at 3 and 7, and replays show the same',
    { timeout: 120_000 },
    async () => {
      const p = await newPlayer();
      const seen: string[][] = [];
      for (let day = 0; day < 8; day++) {
        clock = new Date(`${dayOf(day)}T09:00:00Z`);
        const id = randomUUID();
        const { sessionId, response } = await playDaily(p, true, id);
        seen.push(keysOf(response));
        if (day === 2) {
          // A replayed final guess returns the same rewards and pays nothing more.
          const again = await post(p, `/v1/sessions/${sessionId}/guesses`, {
            guess: 'ZZZZZ',
            clientGuessId: id,
          });
          expect(GuessResponse.parse(again.body).rewards).toEqual(response.rewards);
        }
      }
      expect(seen).toEqual([
        ['daily_complete'],
        ['daily_complete'],
        ['daily_complete', 'streak_3'],
        ['daily_complete'],
        ['daily_complete'],
        ['daily_complete'],
        ['daily_complete', 'streak_7'],
        ['daily_complete'],
      ]);
      const balance = await ledger.balance(p.id);
      expect(balance).toEqual({ purchased: 0n, earned: 8n * 10n + 15n + 40n, promo: 0n });
    },
  );

  it('a lost daily still pays completion but breaks the streak', { timeout: 120_000 }, async () => {
    const p = await newPlayer();
    const results: string[][] = [];
    const plan = [true, true, false, true, true, true];
    for (const [i, win] of plan.entries()) {
      clock = new Date(`${dayOf(10 + i)}T09:00:00Z`);
      results.push(keysOf((await playDaily(p, win)).response));
    }
    // Streak: 1, 2, 0, 1, 2, 3 → streak_3 only on the last day.
    expect(results.at(-1)).toEqual(['daily_complete', 'streak_3']);
    expect(results.slice(0, -1).every((k) => k.length === 1)).toBe(true);
  });

  it('respects rule changes: an inactive rule pays nothing', async () => {
    await db
      .update(rewardRules)
      .set({ active: false })
      .where(eq(rewardRules.key, 'daily_complete'));
    try {
      const p = await newPlayer();
      clock = new Date(`${dayOf(20)}T09:00:00Z`);
      expect((await playDaily(p, true)).response.rewards).toBeUndefined();
    } finally {
      await db
        .update(rewardRules)
        .set({ active: true })
        .where(eq(rewardRules.key, 'daily_complete'));
    }
  });
});

// ---------------------------------------------------------------------------------------
// Head-to-head: matches are inserted directly; the reward logic only reads match_players.

async function wordId(): Promise<string> {
  const [w] = await db.select({ id: words.id }).from(words).limit(1);
  if (w === undefined) throw new Error('no words');
  return w.id;
}

/** A completed match between `ids` (first id wins unless `ranks` says otherwise). */
async function completedMatch(
  ids: string[],
  opts: { seconds?: number; attempts?: number[]; ranks?: number[]; endedAt?: Date } = {},
) {
  const endedAt = opts.endedAt ?? clock;
  const startedAt = new Date(endedAt.getTime() - (opts.seconds ?? 60) * 1000);
  const host = ids[0] ?? '';
  const [room] = await db
    .insert(rooms)
    .values({
      code: 'ZZZZZZ',
      inviteTokenHash: randomBytes(32),
      hostPlayerId: host,
      gameId: GAME_ID,
      capacity: ids.length,
      status: 'closed',
      expiresAt: endedAt,
    })
    .returning({ id: rooms.id });
  const answerWordId = await wordId();
  const [match] = await db
    .insert(matches)
    .values({
      roomId: room?.id ?? '',
      gameId: GAME_ID,
      answerWordId,
      status: 'completed',
      config: {
        language: 'en',
        wordLength: 5,
        maxAttempts: 6,
        durationSeconds: 300,
        countdownSeconds: 3,
        disconnectGraceSeconds: 60,
      },
      startsAt: startedAt,
      deadlineAt: new Date(startedAt.getTime() + 300_000),
      endedAt,
    })
    .returning({ id: matches.id });
  const matchId = match?.id ?? '';
  const ranks = opts.ranks ?? ids.map((_, i) => (i === 0 ? 1 : 2));
  const attempts = opts.attempts ?? ids.map(() => 3);
  const rows: { playerId: string; rank: number; status: string; attemptsUsed: number }[] = [];
  for (const [i, playerId] of ids.entries()) {
    const [session] = await db
      .insert(gameSessions)
      .values({
        playerId,
        gameId: GAME_ID,
        mode: 'match',
        language: 'en',
        matchId,
        answerWordId,
        wordLength: 5,
        maxAttempts: 6,
        status: ranks[i] === 1 ? 'won' : 'lost',
        attemptsUsed: attempts[i] ?? 0,
        endedAt,
      })
      .returning({ id: gameSessions.id });
    const solved = ranks[i] === 1;
    await db.insert(matchPlayers).values({
      matchId,
      playerId,
      sessionId: session?.id ?? '',
      status: solved ? 'solved' : 'failed',
      attemptsUsed: attempts[i] ?? 0,
      solvedAt: solved ? endedAt : null,
      rank: ranks[i] ?? 2,
    });
    rows.push({
      playerId,
      rank: ranks[i] ?? 2,
      status: solved ? 'solved' : 'failed',
      attemptsUsed: attempts[i] ?? 0,
    });
  }
  return db.transaction((tx) =>
    rewards.forMatch(tx, {
      matchId,
      startedAt,
      endedAt,
      puzzleDate: endedAt.toISOString().slice(0, 10),
      players: rows,
    }),
  );
}

const winKeys = (grants: Map<string, { ruleKey: string }[]>, id: string) =>
  (grants.get(id) ?? []).map((g) => g.ruleKey);

describe('head-to-head win rewards (anti-collusion, Backend PRD §9)', () => {
  it(
    'pays a real win once per opponent pair per day, and caps wins per day',
    { timeout: 120_000 },
    async () => {
      clock = new Date('2034-03-01T12:00:00Z');
      const winner = (await newPlayer()).id;
      const first = (await newPlayer()).id;
      expect(winKeys(await completedMatch([winner, first]), winner)).toEqual(['h2h_win']);
      // Same pair, same day: nothing.
      expect(winKeys(await completedMatch([winner, first]), winner)).toEqual([]);
      // New opponents pay until the daily cap (5).
      let paid = 1;
      for (let i = 0; i < 6; i++) {
        const opponent = (await newPlayer()).id;
        paid += winKeys(await completedMatch([winner, opponent]), winner).length;
      }
      expect(paid).toBe(5);
      // Next day the pair pays again.
      clock = new Date('2034-03-02T12:00:00Z');
      expect(winKeys(await completedMatch([winner, first]), winner)).toEqual(['h2h_win']);
      expect((await ledger.balance(winner)).earned).toBe(6n * 5n);
    },
  );

  it('pays nothing for short matches, idle opponents, or losers; ties pay both', async () => {
    clock = new Date('2034-03-05T12:00:00Z');
    const [a, b, c, d] = [
      (await newPlayer()).id,
      (await newPlayer()).id,
      (await newPlayer()).id,
      (await newPlayer()).id,
    ];
    expect((await completedMatch([a, b], { seconds: 19 })).size).toBe(0);
    expect((await completedMatch([a, c], { attempts: [3, 0] })).size).toBe(0);
    const tie = await completedMatch([c, d], { ranks: [1, 1] });
    expect([winKeys(tie, c), winKeys(tie, d)]).toEqual([['h2h_win'], ['h2h_win']]);
    expect(await ledger.balance(b)).toEqual({ purchased: 0n, earned: 0n, promo: 0n });
  });

  it('a match pays a rule once, even if completion runs again', async () => {
    clock = new Date('2034-03-06T12:00:00Z');
    const [a, b] = [(await newPlayer()).id, (await newPlayer()).id];
    await completedMatch([a, b]);
    const [claim] = await db.select().from(rewardClaims).where(eq(rewardClaims.playerId, a));
    const again = await db.transaction((tx) =>
      rewards.forMatch(tx, {
        matchId: claim?.sourceId ?? '',
        startedAt: new Date(clock.getTime() - 60_000),
        endedAt: clock,
        puzzleDate: '2034-03-06',
        players: [
          { playerId: a, rank: 1, status: 'solved', attemptsUsed: 3 },
          { playerId: b, rank: 2, status: 'failed', attemptsUsed: 3 },
        ],
      }),
    );
    expect(again.size).toBe(0);
    expect(
      await db
        .select()
        .from(gemTransactions)
        .where(and(eq(gemTransactions.playerId, a), eq(gemTransactions.type, 'reward_credit'))),
    ).toHaveLength(1);
  });

  it('concurrent completions cannot pay past the cap', { timeout: 120_000 }, async () => {
    clock = new Date('2034-03-07T12:00:00Z');
    const winner = (await newPlayer()).id;
    const opponents = await Promise.all(
      Array.from({ length: 10 }, async () => (await newPlayer()).id),
    );
    const results = await Promise.all(opponents.map((o) => completedMatch([winner, o])));
    expect(results.filter((r) => r.size > 0)).toHaveLength(5);
    expect((await ledger.balance(winner)).earned).toBe(25n);
  });
});

describe('claims', () => {
  it('are append-only', async () => {
    const [claim] = await db.select().from(rewardClaims).limit(1);
    let err: unknown;
    try {
      await db.delete(rewardClaims).where(eq(rewardClaims.id, claim?.id ?? ''));
    } catch (e) {
      err = e;
    }
    expect(pgErrorOf(err)?.code).toBe('23001');
  });
});
