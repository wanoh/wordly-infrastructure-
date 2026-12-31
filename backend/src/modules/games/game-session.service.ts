import { applyGuess, fromFeedbackWire, toFeedbackWire, type Language } from '@wordplay/game-engine';
import type {
  CreateGameSessionRequest,
  GameSessionView,
  GuessRequest,
  GuessResponse,
  GuessView,
  RecentResult,
  RewardGrantView,
  StatsLevel,
  StatsView,
} from '@wordplay/schemas';
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import {
  dailyChallenges,
  gameSessions,
  games,
  guesses,
  playerStats,
  words,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { nextResetAt, puzzleDateFor } from './daily-time.ts';
import type { DailyPlayedLookup } from './games.service.ts';
import { pickPracticeWord, practiceExcludedDates } from './practice.ts';
import {
  toGameSessionView,
  toGuessResponse,
  toRecentResult,
  toStatsView,
  type SessionRecord,
} from './session-view.ts';
import { projectStats, type DailyResult, type StatsProjection } from './stats.ts';
import type { AchievementService } from '../achievements/achievement.service.ts';
import type { RewardService } from '../economy/rewards.service.ts';
import type { Entitlements } from '../subscriptions/entitlements.service.ts';
import { requireFormat } from '../subscriptions/gates.ts';
import type { WordSets } from './word-sets.ts';

export interface GameSessionServiceOptions {
  db: Database;
  wordSets: WordSets;
  dailyTimeZone: string;
  /** Practice allowance (`practice.daily_limit`) and stats level (`stats.level`). */
  entitlements: Pick<Entitlements, 'feature' | 'consumeLimit'>;
  /** Daily completion and streak rewards (Backend PRD §9); none when absent. */
  rewards?: Pick<RewardService, 'forDaily' | 'grantedFor'>;
  /** Achievements earned by a won daily (Backend PRD §12); none when absent. */
  achievements?: Pick<AchievementService, 'onDaily'>;
  now?: () => Date;
}

type SessionRow = typeof gameSessions.$inferSelect;

/** What rebuilding a player's stats found: the view, the projection, this daily's date. */
interface Refreshed {
  view: StatsView;
  projection: StatsProjection;
  puzzleDate: string | null;
}

/**
 * The REST session endpoints serve daily and practice only. Match sessions are reached
 * through `/matches` and the socket, so an answer can never leak to a player before the
 * whole match has ended.
 */
const SOLO_MODES: ('daily' | 'practice')[] = ['daily', 'practice'];

/** Result of one match guess, without the answer. */
export interface MatchGuessOutcome {
  replayed: boolean;
  attemptNo: number;
  feedback: string;
  status: SessionRow['status'];
  attemptsUsed: number;
}
type Db = Database | Transaction;

const engineLanguage = (language: string): Language => {
  if (language === 'en') return language;
  throw new Error(`Game engine does not support language ${language}`);
};

/**
 * Daily and practice sessions and guesses (Backend PRD §5.3). The server is the only
 * authority on answers, outcomes and stats (CLAUDE.md rule 1).
 */
export class GameSessionService {
  readonly #db: Database;
  readonly #wordSets: WordSets;
  readonly #tz: string;
  readonly #entitlements: Pick<Entitlements, 'feature' | 'consumeLimit'>;
  readonly #rewards: GameSessionServiceOptions['rewards'];
  readonly #achievements: GameSessionServiceOptions['achievements'];
  readonly #now: () => Date;

  constructor(options: GameSessionServiceOptions) {
    this.#db = options.db;
    this.#wordSets = options.wordSets;
    this.#tz = options.dailyTimeZone;
    this.#entitlements = options.entitlements;
    this.#rewards = options.rewards;
    this.#achievements = options.achievements;
    this.#now = options.now ?? (() => new Date());
  }

  /** `played` on `GET /challenges/today`: a finished daily session exists. */
  readonly hasFinishedDaily: DailyPlayedLookup = async (playerId, challengeId) => {
    const [row] = await this.#db
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.playerId, playerId),
          eq(gameSessions.dailyChallengeId, challengeId),
          eq(gameSessions.mode, 'daily'),
          ne(gameSessions.status, 'active'),
        ),
      )
      .limit(1);
    return row !== undefined;
  };

  /**
   * Runs inside the caller's (idempotency) transaction. Daily returns the player's existing
   * session for today (200) or creates it (201). Practice resumes the open practice puzzle
   * or consumes one unit of the daily practice allowance and starts a new one.
   */
  async create(
    tx: Transaction,
    playerId: string,
    input: CreateGameSessionRequest,
  ): Promise<{ status: 200 | 201; body: GameSessionView }> {
    const [game] = await tx
      .select()
      .from(games)
      .where(and(eq(games.id, input.gameId), eq(games.active, true)))
      .limit(1);
    if (game === undefined) throw new AppError('NOT_FOUND', 'Unknown game');
    if (!game.modes.includes(input.mode)) {
      throw new AppError('VALIDATION_FAILED', 'Mode not offered for this game');
    }
    await requireFormat(this.#entitlements, playerId, game.minTier);
    const language = input.language ?? game.config.languages[0];
    if (language === undefined || !game.config.languages.includes(language)) {
      throw new AppError('NOT_FOUND', 'Game not offered in that language');
    }
    const now = this.#now();
    const today = puzzleDateFor(now, this.#tz);
    const common = {
      playerId,
      gameId: game.id,
      language,
      wordLength: game.wordLength,
      maxAttempts: game.maxAttempts,
      startedAt: now,
    };

    if (input.mode === 'daily') {
      const [challenge] = await tx
        .select({ id: dailyChallenges.id, wordId: dailyChallenges.wordId })
        .from(dailyChallenges)
        .where(
          and(
            eq(dailyChallenges.gameId, game.id),
            eq(dailyChallenges.language, language),
            eq(dailyChallenges.puzzleDate, today),
          ),
        )
        .limit(1);
      if (challenge === undefined) {
        throw new AppError('MAINTENANCE', "Today's puzzle is not available yet");
      }
      // The partial unique index decides races: exactly one insert wins (acceptance 5).
      const [created] = await tx
        .insert(gameSessions)
        .values({
          ...common,
          mode: 'daily',
          dailyChallengeId: challenge.id,
          answerWordId: challenge.wordId,
          expiresAt: nextResetAt(now, this.#tz),
        })
        .onConflictDoNothing()
        .returning();
      if (created) return { status: 201, body: await this.#view(tx, created) };
      const [existing] = await tx
        .select()
        .from(gameSessions)
        .where(
          and(
            eq(gameSessions.playerId, playerId),
            eq(gameSessions.dailyChallengeId, challenge.id),
            eq(gameSessions.mode, 'daily'),
          ),
        )
        .limit(1);
      if (existing === undefined) throw new Error('daily session conflict without a row');
      return { status: 200, body: await this.#view(tx, existing) };
    }

    // Practice: serialize this player's starts for the game, then resume or start.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`practice:${playerId}:${game.id}`}))`,
    );
    const [open] = await tx
      .select()
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.playerId, playerId),
          eq(gameSessions.gameId, game.id),
          eq(gameSessions.mode, 'practice'),
          eq(gameSessions.status, 'active'),
        ),
      )
      .limit(1);
    if (open) return { status: 200, body: await this.#view(tx, open) };

    // Inside this transaction: the unit is returned if starting the puzzle fails.
    await this.#entitlements.consumeLimit(tx, playerId, 'practice.daily_limit');

    const excluded = await tx
      .select({ word: words.word })
      .from(dailyChallenges)
      .innerJoin(words, eq(words.id, dailyChallenges.wordId))
      .where(
        and(
          eq(dailyChallenges.gameId, game.id),
          eq(dailyChallenges.language, language),
          inArray(dailyChallenges.puzzleDate, practiceExcludedDates(today)),
        ),
      );
    const pick = pickPracticeWord(
      this.#wordSets.answers(language, game.wordLength),
      new Set(excluded.map((e) => e.word)),
    );
    if (pick === undefined) {
      throw new AppError('MAINTENANCE', 'Practice is not available right now');
    }
    const [created] = await tx
      .insert(gameSessions)
      .values({ ...common, mode: 'practice', answerWordId: pick.id })
      .returning();
    if (created === undefined) throw new Error('practice insert returned no row');
    return { status: 201, body: await this.#view(tx, created) };
  }

  /** Own sessions only; others are indistinguishable from missing ones. */
  async get(playerId: string, sessionId: string): Promise<GameSessionView> {
    return this.#db.transaction(async (tx) => {
      const session = await this.#lockOwn(tx, playerId, sessionId);
      return this.#view(tx, await this.#expireIfDue(tx, session));
    });
  }

  /** Resume list: active, unexpired sessions (never contains answers). */
  async active(playerId: string): Promise<GameSessionView[]> {
    return this.#db.transaction(async (tx) => {
      await this.#expireDue(tx, playerId);
      const rows = await tx
        .select()
        .from(gameSessions)
        .where(
          and(
            eq(gameSessions.playerId, playerId),
            eq(gameSessions.status, 'active'),
            inArray(gameSessions.mode, SOLO_MODES),
          ),
        )
        .orderBy(asc(gameSessions.startedAt));
      return Promise.all(rows.map((row) => this.#view(tx, row)));
    });
  }

  /**
   * `GET /sessions/recent`: finished daily and practice sessions, newest first, ended within
   * the plan's `history.days`. Applies due expiries first so a missed daily shows up.
   */
  async recent(playerId: string, limit: number): Promise<RecentResult[]> {
    const days = await this.#entitlements.feature(playerId, 'history.days');
    return this.#db.transaction(async (tx) => {
      await this.#expireDue(tx, playerId);
      const since = new Date(this.#now().getTime() - days * 86_400_000);
      const rows = await tx
        .select({ session: gameSessions, puzzleDate: dailyChallenges.puzzleDate })
        .from(gameSessions)
        .leftJoin(dailyChallenges, eq(dailyChallenges.id, gameSessions.dailyChallengeId))
        .where(
          and(
            eq(gameSessions.playerId, playerId),
            inArray(gameSessions.mode, ['daily', 'practice']),
            ne(gameSessions.status, 'active'),
            gte(gameSessions.endedAt, since),
          ),
        )
        .orderBy(desc(gameSessions.endedAt), desc(gameSessions.id))
        .limit(limit);
      return rows.flatMap(
        (row) => toRecentResult({ ...row.session, puzzleDate: row.puzzleDate }) ?? [],
      );
    });
  }

  /**
   * One guess under a row lock on the session (acceptance 4). A repeated `clientGuessId`
   * returns the original result; refused guesses (unknown word, bad length) consume nothing.
   */
  async guess(playerId: string, sessionId: string, input: GuessRequest): Promise<GuessResponse> {
    const outcome = await this.#db.transaction(async (tx) => {
      const locked = await this.#lockOwn(tx, playerId, sessionId);
      const previous = await this.#previousGuess(tx, locked.id, input.clientGuessId);
      if (previous) {
        const ended = previous.attemptNo === locked.attemptsUsed && locked.status !== 'active';
        const answer = await this.#answerOf(tx, locked);
        const daily = ended && locked.mode === 'daily';
        const stats = daily ? await this.#statsView(tx, locked) : undefined;
        const rewards =
          daily && this.#rewards
            ? await this.#rewards.grantedFor(tx, playerId, { type: 'game_session', id: locked.id })
            : [];
        return {
          kind: 'ok' as const,
          response: toGuessResponse(
            previous,
            {
              status: ended ? locked.status : 'active',
              attemptsUsed: previous.attemptNo,
              maxAttempts: locked.maxAttempts,
            },
            answer,
            stats,
            rewards,
          ),
        };
      }

      const session = await this.#expireIfDue(tx, locked);
      // Return instead of throwing so a just-applied expiry commits.
      if (session.status !== 'active') return { kind: 'finished' as const };
      const { attemptNo, feedback, updated, answer } = await this.#apply(tx, session, input);
      const ended = updated.status !== 'active';
      let stats: StatsView | undefined;
      let rewards: RewardGrantView[] = [];
      if (ended && updated.mode === 'daily') {
        const refreshed = await this.#refreshStats(tx, updated);
        stats = refreshed.view;
        rewards = await this.#dailyRewards(tx, updated, refreshed);
        if (refreshed.puzzleDate !== null) {
          const latest = refreshed.projection.lastDailyDate === refreshed.puzzleDate;
          await this.#achievements?.onDaily(tx, {
            playerId: updated.playerId,
            sessionId: updated.id,
            status: updated.status,
            streak: latest ? refreshed.projection.currentStreak : 0,
          });
        }
      }
      return {
        kind: 'ok' as const,
        response: toGuessResponse({ attemptNo, feedback }, updated, answer, stats, rewards),
      };
    });
    if (outcome.kind === 'finished') {
      throw new AppError('SESSION_FINISHED', 'This puzzle has ended');
    }
    return outcome.response;
  }

  /**
   * A guess in a head-to-head match (Backend PRD §8 "same logic as REST guess"). The caller
   * holds the match lock and has checked the match is running; this locks the session.
   * Never returns the answer: the match service reveals it to everyone at the end.
   */
  async matchGuess(
    tx: Transaction,
    sessionId: string,
    input: GuessRequest,
  ): Promise<MatchGuessOutcome> {
    const [session] = await tx
      .select()
      .from(gameSessions)
      .where(and(eq(gameSessions.id, sessionId), eq(gameSessions.mode, 'match')))
      .for('update')
      .limit(1);
    if (session === undefined) throw new Error('match session not found');
    const previous = await this.#previousGuess(tx, session.id, input.clientGuessId);
    if (previous) {
      // Only a guess ends a session as won/lost; expired/abandoned came later (deadline, forfeit).
      const ended =
        previous.attemptNo === session.attemptsUsed &&
        (session.status === 'won' || session.status === 'lost');
      return {
        replayed: true,
        attemptNo: previous.attemptNo,
        feedback: previous.feedback,
        status: ended ? session.status : 'active',
        attemptsUsed: session.attemptsUsed,
      };
    }
    if (session.status !== 'active') {
      throw new AppError('SESSION_FINISHED', 'Your game in this match has ended');
    }
    const { attemptNo, feedback, updated } = await this.#apply(tx, session, input);
    return {
      replayed: false,
      attemptNo,
      feedback,
      status: updated.status,
      attemptsUsed: updated.attemptsUsed,
    };
  }

  async #previousGuess(tx: Transaction, sessionId: string, clientGuessId: string) {
    const [previous] = await tx
      .select()
      .from(guesses)
      .where(and(eq(guesses.sessionId, sessionId), eq(guesses.clientGuessId, clientGuessId)))
      .limit(1);
    return previous;
  }

  /** Scores and stores one new guess on a locked, active session. */
  async #apply(tx: Transaction, session: SessionRow, input: GuessRequest) {
    const history = await this.#guessesOf(tx, session.id);
    const answer = await this.#answerOf(tx, session);
    const result = applyGuess(
      {
        status: 'active',
        wordLength: session.wordLength,
        maxAttempts: session.maxAttempts,
        guesses: history.map((g) => ({ guess: g.guess, feedback: fromFeedbackWire(g.feedback) })),
      },
      input.guess,
      {
        answer,
        language: engineLanguage(session.language),
        isAllowedWord: (word) =>
          this.#wordSets.isAllowed(session.language, session.wordLength, word),
      },
    );
    if (!result.ok) {
      throw new AppError(result.error, GUESS_ERROR_MESSAGES[result.error]);
    }

    const feedback = toFeedbackWire(result.feedback);
    const ended = result.status !== 'active';
    await tx.insert(guesses).values({
      sessionId: session.id,
      attemptNo: result.attemptNo,
      guess: result.state.guesses[result.attemptNo - 1]?.guess ?? '',
      feedback,
      clientGuessId: input.clientGuessId,
    });
    const [updated] = await tx
      .update(gameSessions)
      .set({
        attemptsUsed: result.attemptNo,
        status: result.status,
        endedAt: ended ? this.#now() : null,
        version: sql`${gameSessions.version} + 1`,
      })
      .where(eq(gameSessions.id, session.id))
      .returning();
    if (updated === undefined) throw new Error('session vanished under lock');
    return { attemptNo: result.attemptNo, feedback, updated, answer };
  }

  /** `GET /stats/me`: daily statistics for one game. */
  async stats(playerId: string, gameId: string): Promise<StatsView> {
    return this.#db.transaction(async (tx) => {
      const [game] = await tx.select().from(games).where(eq(games.id, gameId)).limit(1);
      if (game === undefined) throw new AppError('NOT_FOUND', 'Unknown game');
      await this.#expireDue(tx, playerId, gameId);
      const [row] = await tx
        .select()
        .from(playerStats)
        .where(and(eq(playerStats.playerId, playerId), eq(playerStats.gameId, gameId)))
        .limit(1);
      const projection: StatsProjection = row
        ? { ...row, guessDistribution: row.guessDistribution }
        : projectStats([], game.maxAttempts);
      return toStatsView(
        gameId,
        projection,
        await this.#statsLevelOf(playerId),
        puzzleDateFor(this.#now(), this.#tz),
      );
    });
  }

  // -------------------------------------------------------------------------------------

  #statsLevelOf(playerId: string): Promise<StatsLevel> {
    return this.#entitlements.feature(playerId, 'stats.level');
  }

  async #lockOwn(tx: Transaction, playerId: string, sessionId: string): Promise<SessionRow> {
    const [row] = await tx
      .select()
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.id, sessionId),
          eq(gameSessions.playerId, playerId),
          inArray(gameSessions.mode, SOLO_MODES),
        ),
      )
      .for('update')
      .limit(1);
    if (row === undefined) throw new AppError('NOT_FOUND', 'Session not found');
    return row;
  }

  /** Lazy expiry: daily sessions end at the next reset. */
  async #expireIfDue(tx: Transaction, session: SessionRow): Promise<SessionRow> {
    if (session.status !== 'active' || session.expiresAt === null) return session;
    if (session.expiresAt > this.#now()) return session;
    const [expired] = await tx
      .update(gameSessions)
      .set({
        status: 'expired',
        endedAt: session.expiresAt,
        version: sql`${gameSessions.version} + 1`,
      })
      .where(eq(gameSessions.id, session.id))
      .returning();
    if (expired === undefined) throw new Error('session vanished under lock');
    if (expired.mode === 'daily') await this.#refreshStats(tx, expired);
    return expired;
  }

  async #expireDue(tx: Transaction, playerId: string, gameId?: string): Promise<void> {
    const expired = await tx
      .update(gameSessions)
      .set({
        status: 'expired',
        endedAt: sql`${gameSessions.expiresAt}`,
        version: sql`${gameSessions.version} + 1`,
      })
      .where(
        and(
          eq(gameSessions.playerId, playerId),
          eq(gameSessions.status, 'active'),
          isNotNull(gameSessions.expiresAt),
          lte(gameSessions.expiresAt, this.#now()),
          ...(gameId === undefined ? [] : [eq(gameSessions.gameId, gameId)]),
        ),
      )
      .returning();
    const refreshed = new Set<string>();
    for (const s of expired) {
      if (s.mode !== 'daily' || refreshed.has(s.gameId)) continue;
      refreshed.add(s.gameId);
      await this.#refreshStats(tx, s);
    }
  }

  /**
   * Rewards for a daily that just finished (won or lost; an expired daily earns nothing).
   * The streak counts only if this is the player's latest daily.
   */
  async #dailyRewards(
    tx: Transaction,
    session: SessionRow,
    refreshed: Refreshed,
  ): Promise<RewardGrantView[]> {
    if (this.#rewards === undefined || refreshed.puzzleDate === null) return [];
    if (session.status !== 'won' && session.status !== 'lost') return [];
    const latest = refreshed.projection.lastDailyDate === refreshed.puzzleDate;
    return this.#rewards.forDaily(tx, {
      playerId: session.playerId,
      sessionId: session.id,
      puzzleDate: refreshed.puzzleDate,
      status: session.status,
      streak: latest ? refreshed.projection.currentStreak : 0,
    });
  }

  /** Rebuilds `player_stats` for the session's player and game from finished dailies. */
  async #refreshStats(tx: Transaction, session: SessionRow): Promise<Refreshed> {
    const rows = await tx
      .select({
        sessionId: gameSessions.id,
        puzzleDate: dailyChallenges.puzzleDate,
        status: gameSessions.status,
        attemptsUsed: gameSessions.attemptsUsed,
        maxAttempts: gameSessions.maxAttempts,
      })
      .from(gameSessions)
      .innerJoin(dailyChallenges, eq(dailyChallenges.id, gameSessions.dailyChallengeId))
      .where(
        and(
          eq(gameSessions.playerId, session.playerId),
          eq(gameSessions.gameId, session.gameId),
          eq(gameSessions.mode, 'daily'),
          ne(gameSessions.status, 'active'),
        ),
      );
    const maxAttempts = rows.reduce((m, r) => Math.max(m, r.maxAttempts), session.maxAttempts);
    const results: DailyResult[] = rows.map((r) => ({
      puzzleDate: r.puzzleDate,
      won: r.status === 'won',
      attemptsUsed: r.attemptsUsed,
    }));
    const p = projectStats(results, maxAttempts);
    const values = { ...p, updatedAt: this.#now() };
    await tx
      .insert(playerStats)
      .values({ playerId: session.playerId, gameId: session.gameId, ...values })
      .onConflictDoUpdate({ target: [playerStats.playerId, playerStats.gameId], set: values });
    const view = toStatsView(
      session.gameId,
      p,
      await this.#statsLevelOf(session.playerId),
      puzzleDateFor(this.#now(), this.#tz),
    );
    const puzzleDate = rows.find((r) => r.sessionId === session.id)?.puzzleDate ?? null;
    return { view, projection: p, puzzleDate };
  }

  async #statsView(tx: Transaction, session: SessionRow): Promise<StatsView | undefined> {
    const [row] = await tx
      .select()
      .from(playerStats)
      .where(
        and(eq(playerStats.playerId, session.playerId), eq(playerStats.gameId, session.gameId)),
      )
      .limit(1);
    if (row === undefined) return undefined;
    return toStatsView(
      session.gameId,
      row,
      await this.#statsLevelOf(session.playerId),
      puzzleDateFor(this.#now(), this.#tz),
    );
  }

  async #guessesOf(db: Db, sessionId: string): Promise<GuessView[]> {
    return db
      .select({ attemptNo: guesses.attemptNo, guess: guesses.guess, feedback: guesses.feedback })
      .from(guesses)
      .where(eq(guesses.sessionId, sessionId))
      .orderBy(asc(guesses.attemptNo));
  }

  /** Read server-side only; the mapper decides whether it may leave (L12). */
  async #answerOf(db: Db, session: SessionRow): Promise<string> {
    const [row] = await db
      .select({ word: words.word })
      .from(words)
      .where(eq(words.id, session.answerWordId))
      .limit(1);
    if (row === undefined) throw new Error('session answer word missing');
    return row.word;
  }

  async #view(db: Db, session: SessionRow): Promise<GameSessionView> {
    let puzzleDate: string | null = null;
    if (session.dailyChallengeId !== null) {
      const [c] = await db
        .select({ puzzleDate: dailyChallenges.puzzleDate })
        .from(dailyChallenges)
        .where(eq(dailyChallenges.id, session.dailyChallengeId))
        .limit(1);
      puzzleDate = c?.puzzleDate ?? null;
    }
    const record: SessionRecord = { ...session, puzzleDate };
    return toGameSessionView(
      record,
      await this.#guessesOf(db, session.id),
      await this.#answerOf(db, session),
    );
  }
}

const GUESS_ERROR_MESSAGES = {
  SESSION_FINISHED: 'This puzzle has ended',
  VALIDATION_FAILED: 'Guess must contain letters only',
  INVALID_GUESS_LENGTH: 'Guess has the wrong number of letters',
  NOT_IN_WORD_LIST: 'Not in the word list',
} as const;
