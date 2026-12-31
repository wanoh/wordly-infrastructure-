import { randomBytes, randomUUID } from 'node:crypto';
import { claimIdOf } from '@wordplay/contracts';
import {
  AchievementsResponse,
  AuthSessionResponse,
  GameSessionView,
  GuessResponse,
  MyAchievementsResponse,
  OnchainPublishView,
} from '@wordplay/schemas';
import { and, eq, isNull } from 'drizzle-orm';
import pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { keccak256, toHex, type Hex } from 'viem';
import { createApiApp } from '../../src/api.ts';
import { loadConfig } from '../../src/config/env.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import {
  achievementAttestations,
  achievements,
  chainEvents,
  chainTransactions,
  consents,
  cosmeticItems,
  featureFlags,
  gameSessions,
  games,
  gemTransactions,
  matchPlayers,
  matches,
  playerAchievements,
  playerInventory,
  players,
  rooms,
  wallets,
  words,
} from '../../src/db/schema/index.ts';
import { STARTER_ACHIEVEMENTS, seedAchievements } from '../../src/db/seeds/achievements.ts';
import { seedCosmetics } from '../../src/db/seeds/cosmetics.ts';
import { seedPlans } from '../../src/db/seeds/plans.ts';
import type { RateLimiter } from '../../src/http/rate-limit.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { createRedis } from '../../src/infra/redis.ts';
import {
  ATTESTATIONS_FLAG,
  AchievementService,
  playerRefOf,
} from '../../src/modules/achievements/achievement.service.ts';
import { AttestationProcessor } from '../../src/modules/achievements/attestation.service.ts';
import type { AttestItem } from '../../src/modules/blockchain/attestation-sender.ts';
import { RelayerBudgetError } from '../../src/modules/blockchain/relayer.ts';
import { addDays } from '../../src/modules/games/daily-time.ts';
import { generateSchedule } from '../../src/modules/games/schedule.service.ts';
import { importWordList } from '../../src/modules/games/word-list.service.ts';
import { WordSets } from '../../src/modules/games/word-sets.ts';
import { testEnv } from '../helpers/env.ts';

/**
 * Achievements engine (M7-4). Its own database: the catalogue and `attestations.enabled`
 * are global, so seeding them in the shared database would award other files' players.
 */
const ISOLATED_DB = `wp_achievements_${randomBytes(4).toString('hex')}`;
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

const ORIGIN = 'http://localhost:3000';
const GAME_ID = `a_${randomBytes(4).toString('hex')}`;
const FIRST_DATE = '2035-01-01';
const DAYS = 20;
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
const service = new AchievementService({
  db,
  playerRefSecret: config.PLAYER_REF_SECRET,
  chainId: config.CHAIN_ID,
  minAccountAgeDays: 7,
  now: () => clock,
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
const ANSWERS = makeWords(DAYS + 5, 300_000);
const ALLOWED = makeWords(20, 400_000);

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
  await seedCosmetics(db);
  // Insert-only and idempotent.
  expect(await seedAchievements(db)).toBe(STARTER_ACHIEVEMENTS.length);
  expect(await seedAchievements(db)).toBe(0);
  await db.insert(games).values({
    id: GAME_ID,
    name: 'Achievements test',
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
  await Promise.allSettled([pool.end(), redis.quit()]);
});

// ---------------------------------------------------------------------------------------

interface Player {
  id: string;
  address: string;
  cookie: string;
  csrf: string;
}

async function newPlayer(): Promise<Player> {
  const address = `0x${randomBytes(20).toString('hex')}`;
  const res = await request(app)
    .post('/v1/auth/minipay/session')
    .set('Origin', ORIGIN)
    .send({ address, chainId: config.CHAIN_ID });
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
    address,
    cookie: [pick('wp_session'), pick('wp_csrf')].join('; '),
    csrf: body.session.csrfToken,
  };
}

const write = (p: Player, method: 'post' | 'put', path: string, body: object) => {
  const req = (method === 'post' ? request(app).post(path) : request(app).put(path))
    .set('Origin', ORIGIN)
    .set('Cookie', p.cookie)
    .set('X-CSRF-Token', p.csrf);
  if (path === '/v1/sessions') void req.set('Idempotency-Key', randomUUID());
  return req.send(body);
};
const mine = async (p: Player) => {
  const res = await request(app).get('/v1/me/achievements').set('Cookie', p.cookie);
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toContain('no-store');
  return MyAchievementsResponse.parse(res.body);
};
const setConsent = async (p: Player, granted: boolean) => {
  const res = await write(p, 'put', '/v1/me/consents/onchain', { granted });
  expect(res.status).toBe(200);
  return OnchainPublishView.parse(res.body);
};
const keysOf = (r: MyAchievementsResponse) => r.achievements.map((a) => a.key).sort();

async function setFlag(on: boolean): Promise<void> {
  await db
    .insert(featureFlags)
    .values({ key: ATTESTATIONS_FLAG, value: on })
    .onConflictDoUpdate({ target: featureFlags.key, set: { value: on } });
}

/** Moves the player's account creation `days` before the clock (age eligibility). */
async function ageAccount(p: Player, days: number): Promise<void> {
  await db
    .update(players)
    .set({ createdAt: new Date(clock.getTime() - days * 86_400_000) })
    .where(eq(players.id, p.id));
}

async function verifyWallet(p: Player): Promise<void> {
  await db
    .update(wallets)
    .set({ verification: 'onchain_verified', verifiedAt: clock })
    .where(eq(wallets.playerId, p.id));
}

async function playDaily(p: Player, win: boolean) {
  const res = await write(p, 'post', '/v1/sessions', { gameId: GAME_ID, mode: 'daily' });
  expect([200, 201]).toContain(res.status);
  const view = GameSessionView.parse(res.body);
  const [row] = await db
    .select({ word: words.word })
    .from(gameSessions)
    .innerJoin(words, eq(words.id, gameSessions.answerWordId))
    .where(eq(gameSessions.id, view.id));
  const answer = row?.word ?? '';
  const wrong = ALLOWED.filter((w) => w !== answer);
  const guesses = win ? [answer] : wrong.slice(0, 6);
  let last: GuessResponse | undefined;
  for (const guess of guesses) {
    const r = await write(p, 'post', `/v1/sessions/${view.id}/guesses`, {
      guess,
      clientGuessId: randomUUID(),
    });
    expect(r.status).toBe(200);
    last = GuessResponse.parse(r.body);
  }
  expect(last?.status).toBe(win ? 'won' : 'lost');
}

async function wordId(): Promise<string> {
  const [w] = await db.select({ id: words.id }).from(words).limit(1);
  if (w === undefined) throw new Error('no words');
  return w.id;
}

/** A completed match (winner first), evaluated by the engine as `match.service` does. */
async function completedMatch(winner: string, loser: string, loserAttempts = 3) {
  const answerWordId = await wordId();
  const [room] = await db
    .insert(rooms)
    .values({
      code: 'ZZZZZZ',
      inviteTokenHash: randomBytes(32),
      hostPlayerId: winner,
      gameId: GAME_ID,
      capacity: 2,
      status: 'closed',
      expiresAt: clock,
    })
    .returning({ id: rooms.id });
  const startsAt = new Date(clock.getTime() - 60_000);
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
      startsAt,
      deadlineAt: new Date(startsAt.getTime() + 300_000),
      endedAt: clock,
    })
    .returning({ id: matches.id });
  const matchId = match?.id ?? '';
  const rows = [
    { playerId: winner, rank: 1, status: 'solved', attemptsUsed: 3 },
    { playerId: loser, rank: 2, status: 'failed', attemptsUsed: loserAttempts },
  ] as const;
  for (const r of rows) {
    const [session] = await db
      .insert(gameSessions)
      .values({
        playerId: r.playerId,
        gameId: GAME_ID,
        mode: 'match',
        language: 'en',
        matchId,
        answerWordId,
        wordLength: 5,
        maxAttempts: 6,
        status: r.rank === 1 ? 'won' : 'lost',
        attemptsUsed: r.attemptsUsed,
        endedAt: clock,
      })
      .returning({ id: gameSessions.id });
    await db.insert(matchPlayers).values({
      matchId,
      playerId: r.playerId,
      sessionId: session?.id ?? '',
      status: r.status,
      attemptsUsed: r.attemptsUsed,
      solvedAt: r.rank === 1 ? clock : null,
      rank: r.rank,
    });
  }
  const awards = await db.transaction((tx) => service.onMatch(tx, { matchId, players: rows }));
  return (awards.get(winner) ?? []).map((a) => a.key);
}

async function attestationsOf(p: Player) {
  return db
    .select({
      id: achievementAttestations.id,
      key: achievements.key,
      status: achievementAttestations.status,
      claimId: achievementAttestations.claimId,
      playerRef: achievementAttestations.playerRef,
      subject: achievementAttestations.subjectAddress,
      attempts: achievementAttestations.attempts,
      lastError: achievementAttestations.lastError,
      chainTxId: achievementAttestations.chainTxId,
    })
    .from(achievementAttestations)
    .innerJoin(
      playerAchievements,
      eq(playerAchievements.id, achievementAttestations.playerAchievementId),
    )
    .innerJoin(achievements, eq(achievements.id, playerAchievements.achievementId))
    .where(eq(playerAchievements.playerId, p.id));
}

const onchainIdOf = (key: string): Hex => keccak256(toHex(key));

// ---------------------------------------------------------------------------------------

describe('catalogue', () => {
  it('lists the active starter set publicly, in order, with the linked cosmetic', async () => {
    const res = await request(app).get('/v1/achievements');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('public');
    const body = AchievementsResponse.parse(res.body);
    expect(body.achievements.map((a) => a.key)).toEqual([
      'first_win',
      'streak_7',
      'streak_30',
      'first_h2h_win',
      'h2h_wins_10',
    ]);
    expect(body.achievements[0]).toMatchObject({
      cosmeticSku: 'badge.first_win',
      onchainEligible: true,
      repeatable: false,
      period: 'none',
    });
  });

  it('keys each achievement on-chain as keccak256(key)', async () => {
    const rows = await db
      .select({ key: achievements.key, onchainId: achievements.onchainId })
      .from(achievements);
    for (const r of rows) expect(`0x${r.onchainId.toString('hex')}`).toBe(onchainIdOf(r.key));
  });
});

describe('daily awards', () => {
  it(
    'awards first_win and its badge, then streak_7 on the 7th straight win, never gems',
    { timeout: 180_000 },
    async () => {
      const p = await newPlayer();
      for (let day = 0; day < 7; day++) {
        clock = new Date(`${addDays(FIRST_DATE, day)}T09:00:00Z`);
        await playDaily(p, true);
        const keys = keysOf(await mine(p));
        if (day === 0) expect(keys).toEqual(['first_win']);
        if (day === 5) expect(keys).toEqual(['first_win']);
      }
      const after = await mine(p);
      expect(keysOf(after)).toEqual(['first_win', 'streak_7']);
      // Flag off at launch: nothing is queued for the chain.
      expect(after.achievements.every((a) => a.attestation === null)).toBe(true);
      expect(after.onchain).toMatchObject({ granted: false, attestationsEnabled: false });

      const [badge] = await db
        .select({ source: playerInventory.source })
        .from(playerInventory)
        .innerJoin(cosmeticItems, eq(cosmeticItems.id, playerInventory.itemId))
        .where(and(eq(playerInventory.playerId, p.id), eq(cosmeticItems.sku, 'badge.first_win')));
      expect(badge?.source).toBe('achievement');

      const [evidence] = await db
        .select({ evidence: playerAchievements.evidence })
        .from(playerAchievements)
        .innerJoin(achievements, eq(achievements.id, playerAchievements.achievementId))
        .where(and(eq(playerAchievements.playerId, p.id), eq(achievements.key, 'first_win')));
      expect(evidence?.evidence).toMatchObject({ source: 'game_session', ruleVersion: 1 });

      // Cosmetic only (PO decision): no gem transactions at all in this database's rules.
      const gems = await db
        .select({ id: gemTransactions.id })
        .from(gemTransactions)
        .where(eq(gemTransactions.playerId, p.id));
      expect(gems).toEqual([]);
    },
  );

  it('a lost daily awards nothing', { timeout: 60_000 }, async () => {
    const p = await newPlayer();
    clock = new Date(`${addDays(FIRST_DATE, 10)}T09:00:00Z`);
    await playDaily(p, false);
    expect((await mine(p)).achievements).toEqual([]);
  });

  it('streak_30 needs a 30-day streak on the latest daily', async () => {
    const p = await newPlayer();
    const run = (streak: number) =>
      db.transaction((tx) =>
        service.onDaily(tx, { playerId: p.id, sessionId: randomUUID(), status: 'won', streak }),
      );
    expect((await run(29)).map((a) => a.key)).toEqual(['streak_7']);
    expect((await run(30)).map((a) => a.key)).toEqual(['streak_30']);
    // One-time: never awarded twice.
    expect(await run(31)).toEqual([]);
    expect(
      await db.transaction((tx) =>
        service.onDaily(tx, { playerId: p.id, sessionId: randomUUID(), status: 'lost', streak: 0 }),
      ),
    ).toEqual([]);
  });
});

describe('head-to-head awards (anti-sybil: the opponent must have guessed)', () => {
  it('awards first_h2h_win, then h2h_wins_10 on the tenth qualifying win', async () => {
    clock = new Date(`${addDays(FIRST_DATE, 12)}T12:00:00Z`);
    const winner = await newPlayer();
    const idle = await newPlayer();
    // An opponent who never guessed does not count.
    expect(await completedMatch(winner.id, idle.id, 0)).toEqual([]);
    const seen: string[][] = [];
    for (let i = 0; i < 10; i++) {
      const opponent = await newPlayer();
      seen.push(await completedMatch(winner.id, opponent.id));
    }
    expect(seen[0]).toEqual(['first_h2h_win']);
    expect(seen.slice(1, 9).every((k) => k.length === 0)).toBe(true);
    expect(seen[9]).toEqual(['h2h_wins_10']);
    expect(keysOf(await mine(winner))).toEqual(['first_h2h_win', 'h2h_wins_10']);
    expect((await mine(idle)).achievements).toEqual([]);
  });
});

describe('on-chain publishing consent and eligibility', () => {
  it('queues nothing while attestations.enabled is off, even with consent', async () => {
    await setFlag(false);
    const p = await newPlayer();
    await verifyWallet(p);
    expect(await completedMatch(p.id, (await newPlayer()).id)).toEqual(['first_h2h_win']);
    const view = await setConsent(p, true);
    expect(view).toMatchObject({ granted: true, attestationsEnabled: false, eligible: true });
    expect(await attestationsOf(p)).toEqual([]);
  });

  it(
    'a verified wallet: queued under the keyed pseudonym with the wallet as subject',
    { timeout: 120_000 },
    async () => {
      await setFlag(true);
      const p = await newPlayer();
      await verifyWallet(p);
      expect(await completedMatch(p.id, (await newPlayer()).id)).toEqual(['first_h2h_win']);
      // Awarded before consent: nothing yet.
      expect(await attestationsOf(p)).toEqual([]);

      const view = await setConsent(p, true);
      expect(view).toMatchObject({
        granted: true,
        attestationsEnabled: true,
        eligible: true,
        eligibleFrom: null,
        includesWallet: true,
      });
      const [row] = await attestationsOf(p);
      const ref = playerRefOf(config.PLAYER_REF_SECRET, p.id);
      expect(row).toMatchObject({ key: 'first_h2h_win', status: 'queued', subject: p.address });
      expect(row?.playerRef.equals(ref)).toBe(true);
      expect(`0x${row?.claimId.toString('hex') ?? ''}`).toBe(
        claimIdOf(`0x${ref.toString('hex')}`, onchainIdOf('first_h2h_win'), 0n),
      );
      // The pseudonym is keyed: it is not derivable from the player id alone.
      expect(ref.toString('hex')).not.toContain(p.id.replaceAll('-', ''));

      // New awards after consent are queued as they happen.
      for (let i = 0; i < 9; i++) await completedMatch(p.id, (await newPlayer()).id);
      expect((await attestationsOf(p)).map((r) => r.key).sort()).toEqual([
        'first_h2h_win',
        'h2h_wins_10',
      ]);

      const listed = await mine(p);
      expect(listed.onchain.includesWallet).toBe(true);
      expect(listed.achievements.map((a) => a.attestation?.status)).toEqual(['queued', 'queued']);
      expect(listed.achievements[0]?.attestation).toMatchObject({
        chainId: config.CHAIN_ID,
        txHash: null,
        includesWallet: true,
      });

      // Withdrawing stops what was not sent; granting again queues it afresh.
      expect((await setConsent(p, false)).granted).toBe(false);
      expect((await attestationsOf(p)).map((r) => r.status)).toEqual(['skipped', 'skipped']);
      expect((await setConsent(p, true)).granted).toBe(true);
      expect((await attestationsOf(p)).map((r) => r.status)).toEqual(['queued', 'queued']);
    },
  );

  it(
    'no verified wallet: eligible only after 7 days, then published with a zero subject',
    { timeout: 120_000 },
    async () => {
      await setFlag(true);
      const p = await newPlayer();
      await ageAccount(p, 2);
      await completedMatch(p.id, (await newPlayer()).id);
      const early = await setConsent(p, true);
      expect(early).toMatchObject({ granted: true, eligible: false, includesWallet: false });
      expect(early.eligibleFrom).not.toBeNull();
      expect(await attestationsOf(p)).toEqual([]);

      // Old enough now: the next processor pass backfills it.
      await ageAccount(p, 8);
      const processor = new AttestationProcessor({
        db,
        achievements: service,
        chainId: config.CHAIN_ID,
        maxAttempts: 3,
      });
      expect((await processor.process()).queued).toBeGreaterThanOrEqual(1);
      const [row] = await attestationsOf(p);
      expect(row).toMatchObject({ status: 'queued', subject: null });
      expect((await mine(p)).onchain).toMatchObject({ eligible: true, eligibleFrom: null });
    },
  );

  it('rejects writes without CSRF and reads without a session', async () => {
    const p = await newPlayer();
    const noCsrf = await request(app)
      .put('/v1/me/consents/onchain')
      .set('Origin', ORIGIN)
      .set('Cookie', p.cookie)
      .send({ granted: true });
    expect(noCsrf.status).toBe(403);
    expect((await request(app).get('/v1/me/achievements')).status).toBe(401);
    expect((await write(p, 'put', '/v1/me/consents/onchain', { granted: 'yes' })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------

describe('attestation processor', () => {
  const RELAYER = `0x${'1'.repeat(40)}`;
  let nonce = 0;

  /** A sender that records a pending transaction, as the relayer does. */
  function fakeSender(opts: { onChain?: (claim: Hex) => boolean; fail?: Error } = {}) {
    const calls: AttestItem[][] = [];
    return {
      calls,
      send: async (items: readonly AttestItem[]) => {
        calls.push([...items]);
        if (opts.fail !== undefined) throw opts.fail;
        const claims = items.map((i) => claimIdOf(i.playerRef, i.achievementId, i.periodKey));
        const alreadyOnChain = claims.filter((c) => opts.onChain?.(c) === true);
        const sent = claims.filter((c) => !alreadyOnChain.includes(c));
        if (sent.length === 0) return { sent, alreadyOnChain, tx: null };
        const txHash: Hex = `0x${randomBytes(32).toString('hex')}`;
        const [tx] = await db
          .insert(chainTransactions)
          .values({
            chainId: config.CHAIN_ID,
            purpose: 'attest_batch',
            fromAddress: RELAYER,
            toAddress: `0x${'2'.repeat(40)}`,
            nonce: nonce++,
            txHash,
            gasLimit: 1n,
            maxFeePerGas: 1n,
            maxPriorityFeePerGas: 1n,
            maxCostWei: 1n,
          })
          .returning({ id: chainTransactions.id, nonce: chainTransactions.nonce });
        return {
          sent,
          alreadyOnChain,
          tx: { id: tx?.id ?? '', txHash, nonce: tx?.nonce ?? 0, broadcast: true },
        };
      },
    };
  }

  const processorWith = (sender?: ReturnType<typeof fakeSender>, maxAttempts = 3) =>
    new AttestationProcessor({
      db,
      achievements: service,
      sender,
      chainId: config.CHAIN_ID,
      maxAttempts,
    });

  /** One opted-in player with one queued attestation; everything else in the DB cleared. */
  async function freshQueued(): Promise<Player> {
    // Earlier players' consents would be backfilled into this run: withdraw them all.
    await db.delete(achievementAttestations);
    await db
      .update(consents)
      .set({ revokedAt: clock })
      .where(and(eq(consents.kind, 'onchain_publish'), isNull(consents.revokedAt)));
    await setFlag(true);
    const p = await newPlayer();
    await verifyWallet(p);
    await completedMatch(p.id, (await newPlayer()).id);
    await setConsent(p, true);
    expect((await attestationsOf(p)).map((r) => r.status)).toEqual(['queued']);
    return p;
  }

  const setTxStatus = (id: string | null, status: 'confirmed' | 'failed') =>
    db
      .update(chainTransactions)
      .set({ status, lastError: status === 'failed' ? 'reverted' : null })
      .where(eq(chainTransactions.id, id ?? ''));

  it('sends, waits while pending, confirms, then applies an indexed revocation', async () => {
    const p = await freshQueued();
    const sender = fakeSender();
    const processor = processorWith(sender);
    expect(await processor.process()).toMatchObject({ sent: 1, confirmed: 0 });
    expect(sender.calls[0]?.[0]?.subject.toLowerCase()).toBe(p.address);
    const [submitted] = await attestationsOf(p);
    expect(submitted).toMatchObject({ status: 'submitted', attempts: 1 });

    // Pending: nothing moves, nothing is sent twice.
    expect(await processor.process()).toMatchObject({ sent: 0, confirmed: 0, requeued: 0 });
    await setTxStatus(submitted?.chainTxId ?? null, 'confirmed');
    expect((await processor.process()).confirmed).toBe(1);
    const shown = (await mine(p)).achievements[0]?.attestation;
    expect(shown?.status).toBe('confirmed');
    expect(shown?.txHash).toMatch(/^0x[0-9a-f]{64}$/);

    await db.insert(chainEvents).values({
      chainId: config.CHAIN_ID,
      stream: 'achievementRegistry',
      address: `0x${'2'.repeat(40)}`,
      blockNumber: 10n,
      blockHash: `0x${'a'.repeat(64)}`,
      txHash: `0x${randomBytes(32).toString('hex')}`,
      logIndex: 0,
      eventName: 'AttestationRevoked',
      args: { claimId: `0x${submitted?.claimId.toString('hex') ?? ''}` },
    });
    expect((await processor.process()).revoked).toBe(1);
    expect((await attestationsOf(p))[0]?.status).toBe('revoked');
  });

  it('a failed transaction is requeued, then marked failed after max attempts', async () => {
    const p = await freshQueued();
    const processor = processorWith(fakeSender(), 2);
    expect((await processor.process()).sent).toBe(1);
    const [first] = await attestationsOf(p);
    expect(first).toMatchObject({ status: 'submitted', attempts: 1 });
    await setTxStatus(first?.chainTxId ?? null, 'failed');
    // Requeued, then sent again in the same pass.
    expect(await processor.process()).toMatchObject({ requeued: 1, sent: 1 });
    const [second] = await attestationsOf(p);
    expect(second).toMatchObject({ status: 'submitted', attempts: 2 });
    await setTxStatus(second?.chainTxId ?? null, 'failed');
    expect(await processor.process()).toMatchObject({ failed: 1, sent: 0 });
    expect((await attestationsOf(p))[0]).toMatchObject({ status: 'failed', lastError: 'reverted' });
  });

  it('claims already on-chain are confirmed without a transaction', async () => {
    const p = await freshQueued();
    const result = await processorWith(fakeSender({ onChain: () => true })).process();
    expect(result).toMatchObject({ sent: 0, alreadyOnChain: 1 });
    expect((await attestationsOf(p))[0]?.status).toBe('confirmed');
  });

  it('the daily budget leaves rows queued; RPC errors count attempts', async () => {
    const p = await freshQueued();
    const budget = await processorWith(
      fakeSender({ fail: new RelayerBudgetError(10n, 5n) }),
    ).process();
    expect(budget.budgetBlocked).toBe(1);
    expect((await attestationsOf(p))[0]).toMatchObject({ status: 'queued', attempts: 0 });

    const broken = processorWith(fakeSender({ fail: new Error('rpc down') }), 2);
    await broken.process();
    expect((await attestationsOf(p))[0]).toMatchObject({ status: 'queued', attempts: 1 });
    expect((await broken.process()).failed).toBe(1);
    expect((await attestationsOf(p))[0]).toMatchObject({ status: 'failed', attempts: 2 });
  });

  it('with the flag off it settles but neither queues nor sends', async () => {
    const p = await freshQueued();
    await setFlag(false);
    const sender = fakeSender();
    expect(await processorWith(sender).process()).toMatchObject({ queued: 0, sent: 0 });
    expect(sender.calls).toEqual([]);
    expect((await attestationsOf(p))[0]?.status).toBe('queued');
    await setFlag(true);
  });

  it('withdrawn consent is never sent', async () => {
    const p = await freshQueued();
    await setConsent(p, false);
    const sender = fakeSender();
    await processorWith(sender).process();
    expect(sender.calls).toEqual([]);
    expect((await attestationsOf(p)).map((r) => r.status)).toEqual(['skipped']);
  });
});
