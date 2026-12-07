import { randomBytes } from 'node:crypto';
import { ErrorEnvelope, GamesResponse, TodayChallengeResponse } from '@wordplay/schemas';
import { and, asc, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import { dailyChallenges, games, wordLists, words } from '../../src/db/schema/index.ts';
import { seedGames } from '../../src/db/seeds/games.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { addDays } from '../../src/modules/games/daily-time.ts';
import { generateSchedule } from '../../src/modules/games/schedule.service.ts';
import { canonicalChecksum, sha256Hex } from '../../src/modules/games/word-list.ts';
import {
  importWordList,
  WordListImportError,
  type ImportInput,
} from '../../src/modules/games/word-list.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

const config = loadConfig(
  testEnv({ DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);

beforeAll(async () => {
  await redis.connect();
  await seedGames(db);
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

/** Deterministic distinct A–Z words of `length` (base-26 counter). */
function makeWords(count: number, length: number, offset = 0): string[] {
  return Array.from({ length: count }, (_, i) => {
    let n = i + offset;
    let w = '';
    for (let k = 0; k < length; k++) {
      w = String.fromCharCode(65 + (n % 26)) + w;
      n = Math.floor(n / 26);
    }
    return w;
  });
}

const version = () => `t-${randomBytes(4).toString('hex')}`;
const baseImport = (over: Partial<ImportInput>): ImportInput => ({
  content: makeWords(10, 6).join('\n'),
  language: 'en',
  kind: 'answer',
  wordLength: 6,
  version: version(),
  license: 'CC0-1.0',
  source: 'test fixture',
  publish: false,
  ...over,
});

async function newGame(wordLength: number) {
  const id = `g_${randomBytes(4).toString('hex')}`;
  await db.insert(games).values({
    id,
    name: 'Test',
    wordLength,
    maxAttempts: 6,
    modes: ['daily', 'practice'],
    minTier: 'explorer',
    config: { languages: ['en'] },
  });
  return id;
}

describe('words:import', () => {
  it('stores list metadata, canonical checksum and normalized words', async () => {
    const content = '# fixture\nzzzzzz\n  Aaaaaa \nmmmmmm\n';
    const input = baseImport({ content, license: '  CC-BY-4.0 ' });
    const result = await importWordList(db, input);
    expect(result).toMatchObject({ status: 'created', wordCount: 3, published: false });
    expect(result.checksum).toBe(canonicalChecksum(['AAAAAA', 'MMMMMM', 'ZZZZZZ']));

    const [list] = await db.select().from(wordLists).where(eq(wordLists.id, result.listId));
    expect(list).toMatchObject({
      license: 'CC-BY-4.0',
      source: 'test fixture',
      wordLength: 6,
      kind: 'answer',
    });
    expect(list?.publishedAt).toBeNull();
    const stored = await db
      .select({ word: words.word })
      .from(words)
      .where(eq(words.listId, result.listId))
      .orderBy(asc(words.word));
    expect(stored.map((w) => w.word)).toEqual(['AAAAAA', 'MMMMMM', 'ZZZZZZ']);
  });

  it('versions are immutable: same content → unchanged (and can publish), other content → refused', async () => {
    const input = baseImport({});
    const first = await importWordList(db, input);
    const again = await importWordList(db, {
      ...input,
      content: `${input.content}\n\n`,
      publish: true,
    });
    expect(again).toMatchObject({ status: 'unchanged', listId: first.listId, published: true });
    await expect(
      importWordList(db, { ...input, content: makeWords(11, 6).join('\n') }),
    ).rejects.toThrow(/already exists with different content/);
  });

  it('refuses dirty files with line numbers, empty lists, missing licence, bad sha256', async () => {
    const dirty = await importWordList(
      db,
      baseImport({ content: 'aaaaaa\nbbbbb\naaaaaa\nc1cccc' }),
    ).catch((e: unknown) => e);
    expect(dirty).toBeInstanceOf(WordListImportError);
    expect((dirty as WordListImportError).problems).toEqual([
      { line: 2, reason: 'INVALID_GUESS_LENGTH' },
      { line: 3, reason: 'duplicate' },
      { line: 4, reason: 'VALIDATION_FAILED' },
    ]);
    await expect(importWordList(db, baseImport({ content: '# nothing\n' }))).rejects.toThrow(
      /empty/,
    );
    await expect(importWordList(db, baseImport({ license: ' ' }))).rejects.toThrow(/licence/);
    const content = 'aaaaaa\n';
    await expect(
      importWordList(db, baseImport({ content, expectedSha256: '0'.repeat(64) })),
    ).rejects.toThrow(/SHA-256/);
    await expect(
      importWordList(db, baseImport({ content, expectedSha256: sha256Hex(content).toUpperCase() })),
    ).resolves.toMatchObject({ status: 'created' });
  });
});

describe('schedule:generate', () => {
  // Length 7 lists are used only here.
  const LIST = makeWords(40, 7);
  beforeAll(async () => {
    await importWordList(
      db,
      baseImport({ content: LIST.join('\n'), wordLength: 7, publish: true }),
    );
  });

  const scheduled = async (gameId: string) =>
    db
      .select({
        date: dailyChallenges.puzzleDate,
        wordId: dailyChallenges.wordId,
        word: words.word,
      })
      .from(dailyChallenges)
      .innerJoin(words, eq(words.id, dailyChallenges.wordId))
      .where(eq(dailyChallenges.gameId, gameId))
      .orderBy(asc(dailyChallenges.puzzleDate));

  it('fills each date once with distinct words from the published list; re-runs change nothing', async () => {
    const gameId = await newGame(7);
    const first = await generateSchedule(db, {
      gameId,
      language: 'en',
      from: '2027-01-01',
      days: 30,
    });
    expect(first).toEqual({ created: 30, alreadyScheduled: 0, scheduledThrough: '2027-01-30' });
    const rows = await scheduled(gameId);
    expect(rows.map((r) => r.date)).toEqual(
      Array.from({ length: 30 }, (_, i) => addDays('2027-01-01', i)),
    );
    expect(new Set(rows.map((r) => r.word)).size).toBe(30);
    expect(rows.every((r) => LIST.includes(r.word))).toBe(true);

    const rerun = await generateSchedule(db, {
      gameId,
      language: 'en',
      from: '2027-01-01',
      days: 30,
    });
    expect(rerun.created).toBe(0);
    expect(rerun.alreadyScheduled).toBe(30);
    expect(await scheduled(gameId)).toEqual(rows);
  });

  it('extending keeps existing dates and never repeats within 365 days', async () => {
    const gameId = await newGame(7);
    await generateSchedule(db, { gameId, language: 'en', from: '2027-01-01', days: 10 });
    const before = await scheduled(gameId);
    await generateSchedule(db, { gameId, language: 'en', from: '2027-01-01', days: 40 });
    const after = await scheduled(gameId);
    expect(after.slice(0, 10)).toEqual(before);
    expect(new Set(after.map((r) => r.word)).size).toBe(40);

    // All 40 words used within the window: a 41st date cannot be filled.
    await expect(
      generateSchedule(db, { gameId, language: 'en', from: '2027-02-10', days: 1 }),
    ).rejects.toThrow(/0 eligible answer words for 1 dates/);
    // More than 365 days after the last use, words are eligible again.
    const later = await generateSchedule(db, {
      gameId,
      language: 'en',
      from: addDays('2027-02-09', 366),
      days: 40,
    });
    expect(later.created).toBe(40);
  });

  it('the repeat check follows the word, not the row, across list versions', async () => {
    const gameId = await newGame(7);
    await generateSchedule(db, { gameId, language: 'en', from: '2028-01-01', days: 30 });
    // Re-publish the same words as a new version (new word ids).
    await importWordList(
      db,
      baseImport({ content: LIST.join('\n'), wordLength: 7, publish: true }),
    );
    const more = await generateSchedule(db, {
      gameId,
      language: 'en',
      from: '2028-01-31',
      days: 10,
    });
    expect(more.created).toBe(10);
    const rows = await scheduled(gameId);
    expect(new Set(rows.map((r) => r.word)).size).toBe(40);
  });

  it('concurrent runs do not double-book dates', async () => {
    const gameId = await newGame(7);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        generateSchedule(db, { gameId, language: 'en', from: '2029-01-01', days: 20 }),
      ),
    );
    expect(results.map((r) => r.created).sort((a, b) => b - a)).toEqual([20, 0, 0, 0]);
    expect(await scheduled(gameId)).toHaveLength(20);
  });

  it('refuses unknown games, unoffered languages and missing lists', async () => {
    await expect(
      generateSchedule(db, { gameId: 'nope_x', language: 'en', from: '2027-01-01', days: 1 }),
    ).rejects.toThrow(/Unknown game/);
    const g7 = await newGame(7);
    await expect(
      generateSchedule(db, { gameId: g7, language: 'fr', from: '2027-01-01', days: 1 }),
    ).rejects.toThrow(/not offered/);
    const g9 = await newGame(9);
    await expect(
      generateSchedule(db, { gameId: g9, language: 'en', from: '2027-01-01', days: 1 }),
    ).rejects.toThrow(/No published/);
    await expect(
      generateSchedule(db, { gameId: g7, language: 'en', from: '2027-01-01', days: 0 }),
    ).rejects.toThrow(/days/);
  });
});

describe('WordSets', () => {
  it('loads allowed = allowed ∪ answers for the latest published lists; reload swaps', async () => {
    await newGame(8);
    const answers = makeWords(5, 8);
    const allowed = makeWords(5, 8, 100);
    await importWordList(
      db,
      baseImport({ content: answers.join('\n'), wordLength: 8, publish: true }),
    );
    await importWordList(
      db,
      baseImport({ content: allowed.join('\n'), wordLength: 8, kind: 'allowed', publish: true }),
    );
    // Unpublished lists are ignored.
    await importWordList(db, baseImport({ content: 'ZZZZZZZZ', wordLength: 8, kind: 'allowed' }));

    const sets = new WordSets(db);
    await sets.load();
    for (const w of [...answers, ...allowed]) expect(sets.isAllowed('en', 8, w), w).toBe(true);
    expect(sets.isAllowed('en', 8, 'ZZZZZZZZ')).toBe(false);
    expect(sets.isAllowed('fr', 8, answers[0] ?? '')).toBe(false);
    expect(
      sets
        .answers('en', 8)
        .map((a) => a.word)
        .sort(),
    ).toEqual(answers);

    const v2 = makeWords(5, 8, 500);
    await importWordList(db, baseImport({ content: v2.join('\n'), wordLength: 8, publish: true }));
    await sets.load();
    expect(
      sets
        .answers('en', 8)
        .map((a) => a.word)
        .sort(),
    ).toEqual(v2);
  });
});

describe('HTTP: /v1/games and /v1/challenges/today', () => {
  const noLimits: RateLimiter = {
    hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
  };
  let clock = new Date('2030-06-15T10:00:00Z');
  const app = createApiApp({
    config,
    logger: pino({ level: 'silent' }),
    db,
    redis,
    wordSets: new WordSets(db),
    readiness: {},
    now: () => clock,
    rateLimiter: noLimits,
  });
  let todaysWord = '';

  beforeAll(async () => {
    await importWordList(
      db,
      baseImport({ content: makeWords(30, 5, 7).join('\n'), wordLength: 5, publish: true }),
    );
    await generateSchedule(db, { gameId: 'classic5', language: 'en', from: '2030-06-15', days: 3 });
    const [row] = await db
      .select({ word: words.word })
      .from(dailyChallenges)
      .innerJoin(words, eq(words.id, dailyChallenges.wordId))
      .where(
        and(eq(dailyChallenges.gameId, 'classic5'), eq(dailyChallenges.puzzleDate, '2030-06-15')),
      );
    todaysWord = row?.word ?? '';
  });

  it('GET /v1/games lists active games, cacheable', async () => {
    const res = await request(app).get('/v1/games');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    const classic = GamesResponse.parse(res.body).games.find((g) => g.id === 'classic5');
    expect(classic).toEqual({
      id: 'classic5',
      name: 'Classic',
      wordLength: 5,
      maxAttempts: 6,
      modes: ['daily', 'practice', 'match'],
      minTier: 'explorer',
      languages: ['en'],
    });
  });

  it("today's challenge: metadata only, never the answer, never cached", async () => {
    const res = await request(app).get('/v1/challenges/today?gameId=classic5');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const body = TodayChallengeResponse.parse(res.body);
    expect(body).toMatchObject({
      puzzleDate: '2030-06-15',
      wordLength: 5,
      maxAttempts: 6,
      nextResetAt: '2030-06-16T00:00:00.000Z',
      played: false,
    });
    expect(todaysWord).toMatch(/^[A-Z]{5}$/);
    expect(JSON.stringify(res.body).toUpperCase()).not.toContain(todaysWord);
    expect(Object.keys(res.body as object).sort()).toEqual([
      'challengeId',
      'maxAttempts',
      'nextResetAt',
      'played',
      'puzzleDate',
      'wordLength',
    ]);
  });

  it('a new day serves a different challenge', async () => {
    const day1 = TodayChallengeResponse.parse(
      (await request(app).get('/v1/challenges/today?gameId=classic5')).body,
    );
    clock = new Date('2030-06-16T00:00:00Z');
    const day2 = TodayChallengeResponse.parse(
      (await request(app).get('/v1/challenges/today?gameId=classic5&language=en')).body,
    );
    expect(day2.puzzleDate).toBe('2030-06-16');
    expect(day2.challengeId).not.toBe(day1.challengeId);
    clock = new Date('2030-06-15T10:00:00Z');
  });

  it('errors: bad id 400, unknown game / language 404, unscheduled day 503 MAINTENANCE', async () => {
    expect((await request(app).get('/v1/challenges/today')).status).toBe(400);
    expect((await request(app).get('/v1/challenges/today?gameId=Bad-Id')).status).toBe(400);
    expect((await request(app).get('/v1/challenges/today?gameId=nope_game')).status).toBe(404);
    expect(
      (await request(app).get('/v1/challenges/today?gameId=classic5&language=fr')).status,
    ).toBe(404);
    clock = new Date('2031-01-01T00:00:00Z');
    const res = await request(app).get('/v1/challenges/today?gameId=classic5');
    expect(res.status).toBe(503);
    expect(ErrorEnvelope.parse(res.body).error.code).toBe('MAINTENANCE');
    clock = new Date('2030-06-15T10:00:00Z');
  });
});
