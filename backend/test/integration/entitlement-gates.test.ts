import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthSessionResponse,
  ErrorEnvelope,
  MatchHistoryResponse,
  RecentResultsResponse,
  RoomView,
  StatsView,
  type Features,
  type PlanId,
} from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import {
  cosmeticItems,
  gameSessions,
  games,
  matchPlayers,
  matches,
  planVersions,
  playerInventory,
  players,
  rooms,
  subscriptions,
  usageCounters,
  words,
} from '../../src/db/schema/index.ts';
import { latestSeedVersion, PLAN_SEEDS, seedPlans } from '../../src/db/seeds/plans.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import { puzzleDateFor } from '../../src/modules/games/daily-time.ts';
import { importWordList } from '../../src/modules/games/word-list.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { generateRoomCode, hashInviteToken } from '../../src/modules/matches/room-codes.ts';
import { testEnv } from '../helpers/env.ts';

/**
 * M6-3: every plan feature, for each of the three tiers, at its boundary (General PRD §12).
 * Players get their tier from a live pass row; the clock sits in its own year so usage
 * counters never meet another file's.
 */
const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
const TIERS = ['explorer', 'plus', 'champion'] as const satisfies readonly PlanId[];
const config = loadConfig(
  testEnv({ DATABASE_URL: inject('databaseUrl'), REDIS_URL: inject('redisUrl') }),
);
const { pool, db } = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const noLimits: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterSeconds: 0 }),
};
const clock = new Date('2035-04-01T12:00:00Z');
const wordSets = new WordSets(db);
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

const featuresOf = (plan: PlanId): Features => {
  const explorer = PLAN_SEEDS.find((p) => p.id === 'explorer');
  const own = PLAN_SEEDS.find((p) => p.id === plan);
  if (explorer === undefined || own === undefined) throw new Error(`no ${plan} seed`);
  return { ...latestSeedVersion(explorer).features, ...latestSeedVersion(own).features };
};

/** 3-letter words are used by no other test file, so this file owns the en:3 word set. */
const WORD_LENGTH = 3;
const tag = randomBytes(3).toString('hex');
/** One game per format tier: core (explorer), expanded (plus), all (champion). */
const GAME = { explorer: `g_${tag}_c`, plus: `g_${tag}_e`, champion: `g_${tag}_a` };
let wordId = '';

beforeAll(async () => {
  await redis.connect();
  await seedPlans(db);
  await db.insert(games).values(
    TIERS.map((tier) => ({
      id: GAME[tier],
      name: `Gates ${tier}`,
      wordLength: WORD_LENGTH,
      maxAttempts: 6,
      modes: ['practice', 'match'],
      minTier: tier,
      config: { languages: ['en'] },
    })),
  );
  const answers = Array.from({ length: 40 }, (_, i) =>
    [i % 26, Math.floor(i / 26) % 26, 7].map((n) => String.fromCharCode(65 + n)).join(''),
  );
  const list = await importWordList(db, {
    language: 'en',
    wordLength: WORD_LENGTH,
    license: 'CC0-1.0',
    source: 'test',
    kind: 'answer',
    version: `gates-${tag}`,
    content: answers.join('\n'),
    publish: true,
  });
  const [word] = await db
    .select({ id: words.id })
    .from(words)
    .where(and(eq(words.listId, list.listId), eq(words.word, answers[0] ?? '')))
    .limit(1);
  wordId = word?.id ?? '';
  await wordSets.load();
});
afterAll(async () => {
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  id: string;
  cookie: string;
  csrf: string;
}

async function playerOn(plan: PlanId): Promise<Player> {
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
  const cookie = [pick('wp_session'), pick('wp_csrf')].join('; ');
  const [row] = await db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.publicHandle, body.player.handle));
  const id = row?.id ?? '';
  if (plan !== 'explorer') {
    const [version] = await db
      .select({ id: planVersions.id })
      .from(planVersions)
      .where(and(eq(planVersions.planId, plan), eq(planVersions.version, 'v1')));
    await db.insert(subscriptions).values({
      playerId: id,
      planVersionId: version?.id ?? '',
      status: 'active',
      periodStart: new Date(clock.getTime() - DAY),
      periodEnd: new Date(clock.getTime() + 29 * DAY),
    });
  }
  return { id, cookie, csrf: body.session.csrfToken };
}

const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error;

const post = (p: Player, path: string, body: object) =>
  request(app)
    .post(path)
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf)
    .set('Idempotency-Key', randomUUID())
    .send(body);

const get = (p: Player, path: string) => request(app).get(path).set('Cookie', p.cookie);

/** Today's usage of an allowance, set directly (the boundary under test is the next unit). */
async function setUsed(p: Player, key: keyof Features, count: number): Promise<void> {
  await db
    .insert(usageCounters)
    .values({ playerId: p.id, featureKey: key, periodKey: puzzleDateFor(clock, 'UTC'), count })
    .onConflictDoUpdate({
      target: [usageCounters.playerId, usageCounters.featureKey, usageCounters.periodKey],
      set: { count },
    });
}

async function used(p: Player, key: keyof Features): Promise<number> {
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(and(eq(usageCounters.playerId, p.id), eq(usageCounters.featureKey, key)));
  return row?.count ?? 0;
}

const startPractice = (p: Player, gameId = GAME.explorer) =>
  post(p, '/v1/sessions', { gameId, mode: 'practice' });

/** Ends the player's open practice puzzle so the next start is a new one. */
async function endPractice(p: Player): Promise<void> {
  await db
    .update(gameSessions)
    .set({ status: 'lost', endedAt: clock })
    .where(and(eq(gameSessions.playerId, p.id), eq(gameSessions.status, 'active')));
}

// ---------------------------------------------------------------------------------------

describe.each(TIERS)('%s', (tier) => {
  const features = featuresOf(tier);

  it('practice.daily_limit: the unit at the limit is refused only on a capped plan', async () => {
    const p = await playerOn(tier);
    const limit = featuresOf('explorer')['practice.daily_limit'] ?? 0;
    await setUsed(p, 'practice.daily_limit', limit - 1);
    expect((await startPractice(p)).status).toBe(201); // the last unit
    await endPractice(p);
    const next = await startPractice(p);
    if (features['practice.daily_limit'] === null) {
      expect(next.status).toBe(201);
      expect(await used(p, 'practice.daily_limit')).toBe(limit + 1);
    } else {
      expect(next.status).toBe(403);
      expect(errorOf(next)).toMatchObject({
        code: 'LIMIT_REACHED',
        details: { feature: 'practice.daily_limit', limit },
      });
      expect(await used(p, 'practice.daily_limit')).toBe(limit);
    }
  });

  it('rooms.create_daily_limit: the room at the limit is refused only on a capped plan', async () => {
    const p = await playerOn(tier);
    const limit = featuresOf('explorer')['rooms.create_daily_limit'] ?? 0;
    await setUsed(p, 'rooms.create_daily_limit', limit - 1);
    const last = await post(p, '/v1/rooms', { gameId: GAME.explorer });
    expect(last.status).toBe(201);
    const room = RoomView.parse(last.body);
    expect((await post(p, `/v1/rooms/${room.id}/leave`, {})).status).toBe(204);
    const next = await post(p, '/v1/rooms', { gameId: GAME.explorer });
    if (features['rooms.create_daily_limit'] === null) {
      expect(next.status).toBe(201);
    } else {
      expect(next.status).toBe(403);
      expect(errorOf(next)).toMatchObject({
        code: 'LIMIT_REACHED',
        details: { feature: 'rooms.create_daily_limit', limit },
      });
    }
  });

  it('stats.level: statistics come at the plan level', async () => {
    const p = await playerOn(tier);
    const res = await get(p, `/v1/stats/me?gameId=${GAME.explorer}`);
    expect(res.status).toBe(200);
    expect(StatsView.parse(res.body).level).toBe(features['stats.level']);
  });

  it.each(TIERS)(
    'formats.allowed: practice and room creation for a %s-tier game',
    async (gameTier) => {
      const p = await playerOn(tier);
      const allowed = TIERS.indexOf(gameTier) <= TIERS.indexOf(tier);
      const practice = await startPractice(p, GAME[gameTier]);
      const before = await used(p, 'rooms.create_daily_limit');
      const room = await post(p, '/v1/rooms', { gameId: GAME[gameTier] });
      if (allowed) {
        expect(practice.status).toBe(201);
        expect(room.status).toBe(201);
      } else {
        for (const res of [practice, room]) {
          expect(res.status).toBe(403);
          expect(errorOf(res)).toMatchObject({
            code: 'ENTITLEMENT_REQUIRED',
            details: { feature: 'formats.allowed' },
          });
        }
        // Refused before any allowance is used.
        expect(await used(p, 'rooms.create_daily_limit')).toBe(before);
        expect(await used(p, 'practice.daily_limit')).toBe(0);
      }
    },
  );

  it('rooms.customization: default settings are open to every plan', async () => {
    const p = await playerOn(tier);
    const res = await post(p, '/v1/rooms', { gameId: GAME.explorer, settings: {} });
    expect(res.status).toBe(201);
  });

  it('history.days: results and matches inside the window only', async () => {
    const p = await playerOn(tier);
    const days = features['history.days'];
    // Just inside and just outside both windows (30 and 365 days).
    const ages = [29.5, 30.5, 364.5, 365.5];
    for (const age of ages) await endedAt(p, new Date(clock.getTime() - age * DAY));
    const visible = ages.filter((a) => a < days).length;

    const recent = await get(p, '/v1/sessions/recent?limit=20');
    expect(recent.status).toBe(200);
    expect(RecentResultsResponse.parse(recent.body).sessions).toHaveLength(visible);

    const history = await get(p, '/v1/matches/history');
    expect(history.status).toBe(200);
    expect(history.headers['cache-control']).toBe('private, no-store');
    const page = MatchHistoryResponse.parse(history.body);
    expect(page.windowDays).toBe(days);
    expect(page.matches).toHaveLength(visible);
    expect(page.nextCursor).toBeNull();
  });

  it('cosmetics.collections: pass items are usable only with their collection', async () => {
    const p = await playerOn(tier);
    for (const itemTier of ['plus', 'champion'] as const) {
      const item = await passItem(p, itemTier);
      const res = await request(app)
        .put('/v1/inventory/equipped')
        .set('Origin', ORIGIN)
        .set('Cookie', p.cookie)
        .set('X-CSRF-Token', p.csrf)
        .send({ slot: 'room_theme', itemId: item });
      if (TIERS.indexOf(itemTier) <= TIERS.indexOf(tier)) {
        expect(res.status).toBe(200);
      } else {
        expect(res.status).toBe(403);
        expect(errorOf(res)).toMatchObject({
          code: 'ENTITLEMENT_REQUIRED',
          details: { feature: 'cosmetics.collections', minTier: itemTier },
        });
      }
    }
  });
});

describe('GET /v1/matches/history', () => {
  it('pages newest first by cursor and refuses a bad cursor', async () => {
    const p = await playerOn('plus');
    const opponent = await playerOn('explorer');
    const ids: string[] = [];
    for (const age of [1, 2, 3]) {
      ids.push(await endedAt(p, new Date(clock.getTime() - age * DAY), opponent));
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(
        p,
        `/v1/matches/history?limit=2${cursor === null ? '' : `&cursor=${cursor}`}`,
      );
      expect(res.status).toBe(200);
      const page = MatchHistoryResponse.parse(res.body);
      for (const m of page.matches) {
        seen.push(m.id);
        expect(m).toMatchObject({ status: 'completed', rank: 1, myStatus: 'solved' });
        expect(m.opponents).toHaveLength(1);
        expect(m).not.toHaveProperty('answer');
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(ids);

    const bad = await get(p, '/v1/matches/history?cursor=bm9wZQ');
    expect(bad.status).toBe(400);
    expect(errorOf(bad).code).toBe('VALIDATION_FAILED');
    expect((await request(app).get('/v1/matches/history')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------

/**
 * One finished practice result and one completed match (won by `p`), both ended at `at`.
 * Returns the match id.
 */
async function endedAt(p: Player, at: Date, opponent?: Player): Promise<string> {
  const startedAt = new Date(at.getTime() - 60_000);
  const common = {
    gameId: GAME.explorer,
    language: 'en',
    wordLength: WORD_LENGTH,
    maxAttempts: 6,
    answerWordId: wordId,
    startedAt,
  };
  await db.insert(gameSessions).values({
    ...common,
    playerId: p.id,
    mode: 'practice',
    status: 'lost',
    attemptsUsed: 6,
    endedAt: at,
  });
  const [room] = await db
    .insert(rooms)
    .values({
      code: generateRoomCode(),
      inviteTokenHash: hashInviteToken(randomUUID()),
      hostPlayerId: p.id,
      gameId: GAME.explorer,
      capacity: 2,
      status: 'closed',
      createdAt: startedAt,
      expiresAt: at,
    })
    .returning({ id: rooms.id });
  const [match] = await db
    .insert(matches)
    .values({
      roomId: room?.id ?? '',
      gameId: GAME.explorer,
      answerWordId: wordId,
      status: 'completed',
      config: {
        language: 'en',
        wordLength: WORD_LENGTH,
        maxAttempts: 6,
        durationSeconds: 120,
        countdownSeconds: 3,
        disconnectGraceSeconds: 15,
      },
      startsAt: startedAt,
      deadlineAt: new Date(startedAt.getTime() + 120_000),
      endedAt: at,
    })
    .returning({ id: matches.id });
  const matchId = match?.id ?? '';
  const seat = async (who: Player, rank: number, solved: boolean) => {
    const [session] = await db
      .insert(gameSessions)
      .values({
        ...common,
        playerId: who.id,
        mode: 'match',
        matchId,
        status: solved ? 'won' : 'lost',
        attemptsUsed: solved ? 3 : 6,
        endedAt: at,
      })
      .returning({ id: gameSessions.id });
    await db.insert(matchPlayers).values({
      matchId,
      playerId: who.id,
      sessionId: session?.id ?? '',
      status: solved ? 'solved' : 'failed',
      attemptsUsed: solved ? 3 : 6,
      solvedAt: solved ? at : null,
      rank,
    });
  };
  await seat(p, 1, true);
  if (opponent) await seat(opponent, 2, false);
  return matchId;
}

/** A subscription-source room theme of a pass collection, owned by the player. */
async function passItem(p: Player, minTier: 'plus' | 'champion'): Promise<string> {
  const [item] = await db
    .insert(cosmeticItems)
    .values({
      sku: `gates.${tag}.${minTier}.${randomBytes(3).toString('hex')}`,
      category: 'room_theme',
      name: `Gates ${minTier}`,
      previewAsset: '/cosmetics/rooms/galaxy.svg',
      priceGems: null,
      minTier,
      sourceRule: 'subscription',
    })
    .returning({ id: cosmeticItems.id });
  const id = item?.id ?? '';
  await db.insert(playerInventory).values({ playerId: p.id, itemId: id, source: 'subscription' });
  return id;
}
