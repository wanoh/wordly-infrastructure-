import type {
  GuessRequest,
  MatchGuessResultPayload,
  MatchPlayerStatus,
  MatchResultEntry,
  MatchStartAck,
  MatchView,
  RoomStatus,
} from '@wordplay/schemas';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  dailyChallenges,
  gameSessions,
  games,
  guesses,
  matchEvents,
  matchPlayers,
  matches,
  players,
  roomMembers,
  rooms,
  words,
  type MatchConfig,
  type StoredResultEntry,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { uuidv7 } from '../../lib/uuid.ts';
import { puzzleDateFor } from '../games/daily-time.ts';
import type { AchievementService } from '../achievements/achievement.service.ts';
import type { RewardService } from '../economy/rewards.service.ts';
import type { GameSessionService } from '../games/game-session.service.ts';
import { pickPracticeWord, practiceExcludedDates } from '../games/practice.ts';
import type { WordSets } from '../games/word-sets.ts';
import { rankPlayers, type RankInput } from './ranking.ts';
import type { RoomChange } from './room.service.ts';

/** Server events the match produces; sent after the transaction commits. */
export type MatchOutbound =
  | {
      to: 'room';
      roomId: string;
      matchId: string;
      seq: number;
      event: 'match:countdown' | 'match:started' | 'match:progress' | 'match:ended';
      payload: Record<string, unknown>;
    }
  | {
      to: 'player';
      playerId: string;
      roomId: string;
      matchId: string;
      seq: number;
      event: 'match:guess_result';
      payload: MatchGuessResultPayload;
    };

/** Durable timers (BullMQ delayed jobs in production; Backend PRD §8). */
export interface MatchTimers {
  scheduleStart(matchId: string, at: Date): Promise<void>;
  scheduleDeadline(matchId: string, at: Date): Promise<void>;
  /** Replaces any earlier grace timer for this player in this match. */
  scheduleGrace(matchId: string, playerId: string, at: Date): Promise<void>;
}

export interface MatchRules {
  /** D-06: 5 minutes. */
  durationSeconds: number;
  /** Backend PRD §8: 3 s countdown. */
  countdownSeconds: number;
  /** D-06: 60 s; the match timer keeps running. */
  disconnectGraceSeconds: number;
}

export interface MatchServiceOptions {
  db: Database;
  /** Picking answers (`start` only; the worker never starts matches). */
  wordSets: Pick<WordSets, 'answers'>;
  /** Scoring guesses with the REST rules (`guess` only). */
  sessions: Pick<GameSessionService, 'matchGuess'>;
  dailyTimeZone: string;
  rules: MatchRules;
  /** `ROOM_IDLE_TTL_SECONDS`: the room's idle window after a match. */
  roomIdleTtlSeconds: number;
  timers: MatchTimers;
  /** Whether a player has a live socket in the room (grace check). */
  isConnected: (roomId: string, playerId: string) => Promise<boolean>;
  onEvents?: (events: MatchOutbound[]) => void;
  onRoomChanges?: (changes: RoomChange[]) => void;
  onTimerError?: (err: unknown) => void;
  /** H2H win rewards, granted in the completing transaction (Backend PRD §9). */
  rewards?: Pick<RewardService, 'forMatch'>;
  /** Achievements earned by a qualifying H2H win, in the same transaction (PRD §12). */
  achievements?: Pick<AchievementService, 'onMatch'>;
  now?: () => Date;
}

type MatchRow = typeof matches.$inferSelect;
type PlayerRow = typeof matchPlayers.$inferSelect;
type Db = Database | Transaction;

/** Collected inside a transaction, published after it commits. */
interface Effects {
  events: MatchOutbound[];
  rooms: RoomChange[];
}

/** A start job may fire a little early (clock skew between nodes); within this it counts. */
const START_SLACK_MS = 250;
/** A deadline job that fires early waits at most this long for the deadline. */
const DEADLINE_WAIT_MAX_MS = 2000;

const RUNNING = ['pending', 'active'] as const;

const playerStatusOf = (session: 'active' | 'won' | 'lost' | 'expired' | 'abandoned') =>
  session === 'won' ? 'solved' : session === 'active' ? 'active' : 'failed';

/**
 * Head-to-head matches (General PRD §7.3, Backend PRD §8): start, timers, guesses, grace,
 * completion with D-06 ranking, answer reveal; a rematch is simply the next start in the
 * same room. Every mutation locks the room row, then the match row (`FOR UPDATE`), bumps
 * `matches.seq` once per transition, appends to `match_events` and publishes after commit.
 * Timers are idempotent: a late or repeated job finds nothing to do. Guesses, reads and a
 * periodic sweep apply due transitions too, so a lost job only delays a transition.
 */
export class MatchService {
  readonly #o: MatchServiceOptions;
  readonly #now: () => Date;

  constructor(options: MatchServiceOptions) {
    this.#o = options;
    this.#now = options.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------------------------------
  // Commands

  /** `match:start` (host only; room full; everyone ready). */
  async start(playerId: string, roomId: string): Promise<MatchStartAck> {
    const match = await this.#mutate(async (tx, fx) => {
      const room = await this.#lockRoom(tx, roomId);
      const members = await tx
        .select({ playerId: roomMembers.playerId, ready: roomMembers.ready })
        .from(roomMembers)
        .where(and(eq(roomMembers.roomId, roomId), isNull(roomMembers.leftAt)))
        .orderBy(asc(roomMembers.joinedAt));
      if (!members.some((m) => m.playerId === playerId)) {
        throw new AppError('NOT_FOUND', 'Room not found');
      }
      const now = this.#now();
      if (room.status === 'open' && room.expiresAt <= now) {
        throw new AppError('ROOM_CLOSED', 'This room has closed');
      }
      if (room.status === 'in_match') throw new AppError('CONFLICT', 'A match is in progress');
      if (room.status !== 'open') throw new AppError('ROOM_CLOSED', 'This room has closed');
      if (room.hostPlayerId !== playerId) {
        throw new AppError('FORBIDDEN', 'Only the host can start the match');
      }
      if (members.length < room.capacity) {
        throw new AppError('CONFLICT', 'Waiting for players', { details: { reason: 'not_full' } });
      }
      if (!members.every((m) => m.ready)) {
        throw new AppError('CONFLICT', 'Not everyone is ready', {
          details: { reason: 'not_ready' },
        });
      }

      const [game] = await tx.select().from(games).where(eq(games.id, room.gameId)).limit(1);
      const language = game?.config.languages[0];
      if (game === undefined || !game.active || language === undefined) {
        throw new AppError('MAINTENANCE', 'This game is not available right now');
      }
      const answer = await this.#pickAnswer(tx, room.id, game.id, language, game.wordLength);

      const { countdownSeconds, durationSeconds, disconnectGraceSeconds } = this.#o.rules;
      const startsAt = new Date(now.getTime() + countdownSeconds * 1000);
      const deadlineAt = new Date(startsAt.getTime() + durationSeconds * 1000);
      const config: MatchConfig = {
        language,
        wordLength: game.wordLength,
        maxAttempts: game.maxAttempts,
        durationSeconds,
        countdownSeconds,
        disconnectGraceSeconds,
      };
      const matchId = uuidv7(now.getTime());
      const [created] = await tx
        .insert(matches)
        .values({
          id: matchId,
          roomId: room.id,
          gameId: game.id,
          answerWordId: answer,
          status: 'pending',
          config,
          seq: 1,
          startsAt,
          deadlineAt,
        })
        .returning();
      if (created === undefined) throw new Error('match insert returned no row');
      for (const m of members) {
        const [session] = await tx
          .insert(gameSessions)
          .values({
            playerId: m.playerId,
            gameId: game.id,
            mode: 'match',
            language,
            matchId,
            answerWordId: answer,
            wordLength: game.wordLength,
            maxAttempts: game.maxAttempts,
            startedAt: startsAt,
          })
          .returning({ id: gameSessions.id });
        if (session === undefined) throw new Error('match session insert returned no row');
        await tx
          .insert(matchPlayers)
          .values({ matchId, playerId: m.playerId, sessionId: session.id });
      }
      await tx
        .update(roomMembers)
        .set({ ready: false })
        .where(and(eq(roomMembers.roomId, room.id), isNull(roomMembers.leftAt)));
      // The room stays alive through the match and an idle period after it.
      await this.#updateRoom(tx, room.id, {
        status: 'in_match',
        expiresAt: new Date(deadlineAt.getTime() + this.#roomIdleMs()),
      });
      fx.rooms.push({ roomId: room.id, left: [], ended: false });
      await this.#event(tx, fx, created, 1, 'match:countdown', {
        startsAt: startsAt.toISOString(),
      });
      return created;
    });

    // After commit. A failure here is covered by lazy transitions and the sweep.
    try {
      await this.#o.timers.scheduleStart(match.id, match.startsAt);
      await this.#o.timers.scheduleDeadline(match.id, match.deadlineAt);
    } catch (err) {
      this.#o.onTimerError?.(err);
    }
    return { matchId: match.id, startsAt: match.startsAt.toISOString() };
  }

  /** `match:guess`: same rules as the REST guess, plus progress and ranking. */
  async guess(
    playerId: string,
    input: GuessRequest & { matchId: string },
  ): Promise<MatchGuessResultPayload> {
    const outcome = await this.#mutate(async (tx, fx) => {
      const match = await this.#lock(tx, input.matchId);
      const me = await this.#player(tx, match.id, playerId);
      let current = await this.#applyDue(tx, fx, match);
      if (current.status === 'pending') {
        throw new AppError('CONFLICT', 'The match has not started yet');
      }
      // A repeated clientGuessId still returns its original result after the end.
      if (current.status !== 'active') {
        const replay = await this.#replay(tx, me.sessionId, input.clientGuessId);
        return replay ?? ('finished' as const);
      }
      const result = await this.#o.sessions.matchGuess(tx, me.sessionId, {
        guess: input.guess,
        clientGuessId: input.clientGuessId,
      });
      const status: MatchPlayerStatus =
        me.status === 'forfeited' ? 'forfeited' : playerStatusOf(result.status);
      const payload: MatchGuessResultPayload = {
        attemptNo: result.attemptNo,
        feedback: result.feedback,
        status,
      };
      if (result.replayed) return payload;

      const now = this.#now();
      await tx
        .update(matchPlayers)
        .set({
          attemptsUsed: result.attemptsUsed,
          status,
          ...(status === 'solved' && { solvedAt: now }),
        })
        .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.playerId, playerId)));
      current = await this.#bump(tx, current);
      fx.events.push({
        to: 'player',
        playerId,
        roomId: current.roomId,
        matchId: current.id,
        seq: current.seq,
        event: 'match:guess_result',
        payload,
      });
      await this.#progress(tx, fx, current, playerId, result.attemptsUsed, status);
      await this.#finishIfDone(tx, fx, current);
      return payload;
    });
    if (outcome === 'finished') throw new AppError('SESSION_FINISHED', 'This match has ended');
    return outcome;
  }

  /** Start timer: pending → active once `startsAt` is reached. */
  async activate(matchId: string): Promise<void> {
    await this.#mutate(async (tx, fx) => {
      const match = await this.#lockIfExists(tx, matchId);
      if (match !== undefined) await this.#applyDue(tx, fx, match);
    });
  }

  /** Deadline timer: ends the match if it is still running. */
  async expire(matchId: string): Promise<void> {
    const [row] = await this.#o.db
      .select({ deadlineAt: matches.deadlineAt })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    if (row === undefined) return;
    const early = row.deadlineAt.getTime() - this.#now().getTime();
    if (early > 0 && early <= DEADLINE_WAIT_MAX_MS) {
      await new Promise((resolve) => setTimeout(resolve, early + 10));
    }
    await this.activate(matchId);
  }

  /**
   * The player's last socket in the room went away. If they are playing a running match,
   * they have `disconnectGraceSeconds` to come back before they forfeit; the match timer
   * keeps running meanwhile.
   */
  async playerDisconnected(roomId: string, playerId: string): Promise<void> {
    const [running] = await this.#o.db
      .select({ id: matches.id, config: matches.config })
      .from(matches)
      .innerJoin(
        matchPlayers,
        and(eq(matchPlayers.matchId, matches.id), eq(matchPlayers.playerId, playerId)),
      )
      .where(
        and(
          eq(matches.roomId, roomId),
          inArray(matches.status, [...RUNNING]),
          eq(matchPlayers.status, 'active'),
        ),
      )
      .limit(1);
    if (running === undefined) return;
    const at = new Date(this.#now().getTime() + running.config.disconnectGraceSeconds * 1000);
    try {
      await this.#o.timers.scheduleGrace(running.id, playerId, at);
    } catch (err) {
      this.#o.onTimerError?.(err);
    }
  }

  /** Grace timer: forfeits the player unless they reconnected. */
  async graceExpired(matchId: string, playerId: string): Promise<void> {
    const [row] = await this.#o.db
      .select({ roomId: matches.roomId })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    if (row === undefined || (await this.#o.isConnected(row.roomId, playerId))) return;
    await this.#mutate(async (tx, fx) => {
      const match = await this.#lockIfExists(tx, matchId);
      if (match === undefined) return;
      const current = await this.#applyDue(tx, fx, match);
      if (!(RUNNING as readonly string[]).includes(current.status)) return;
      await this.#forfeit(tx, fx, current, playerId);
    });
  }

  /**
   * Called by the room service, inside its transaction (room row already locked), when a
   * player leaves a room during a match: they forfeit. Returns the publish step to run
   * after that transaction commits.
   */
  async forfeitOnLeave(tx: Transaction, roomId: string, playerId: string): Promise<() => void> {
    const fx: Effects = { events: [], rooms: [] };
    const [running] = await tx
      .select()
      .from(matches)
      .where(and(eq(matches.roomId, roomId), inArray(matches.status, [...RUNNING])))
      .for('update')
      .limit(1);
    if (running !== undefined) {
      const current = await this.#applyDue(tx, fx, running);
      if ((RUNNING as readonly string[]).includes(current.status)) {
        await this.#forfeit(tx, fx, current, playerId);
      }
    }
    return () => {
      this.#publish(fx);
    };
  }

  /**
   * Sweep (maintenance job): applies due starts and deadlines whose timers were lost.
   * Returns how many matches it moved.
   */
  async sweep(limit = 100): Promise<number> {
    const now = this.#now();
    const due = await this.#o.db
      .select({ id: matches.id })
      .from(matches)
      .where(
        and(
          inArray(matches.status, [...RUNNING]),
          sql`((${matches.status} = 'pending' and ${matches.startsAt} <= ${now})
            or ${matches.deadlineAt} <= ${now})`,
        ),
      )
      .orderBy(asc(matches.deadlineAt))
      .limit(limit);
    for (const { id } of due) await this.activate(id);
    return due.length;
  }

  // ---------------------------------------------------------------------------------------
  // Reads

  /** `match:resync` and `GET /v1/matches/:id`: participants only. */
  async view(playerId: string, matchId: string): Promise<MatchView> {
    // Apply a due transition first so the snapshot is never stale past a deadline.
    const [exists] = await this.#o.db
      .select({
        status: matches.status,
        startsAt: matches.startsAt,
        deadlineAt: matches.deadlineAt,
      })
      .from(matches)
      .innerJoin(
        matchPlayers,
        and(eq(matchPlayers.matchId, matches.id), eq(matchPlayers.playerId, playerId)),
      )
      .where(eq(matches.id, matchId))
      .limit(1);
    if (exists === undefined) throw new AppError('NOT_FOUND', 'Match not found');
    if (this.#isDue(exists)) await this.activate(matchId);
    return this.#view(this.#o.db, playerId, matchId);
  }

  // ---------------------------------------------------------------------------------------
  // Transitions (inside a transaction that holds the room and match locks)

  #isDue(m: Pick<MatchRow, 'status' | 'startsAt' | 'deadlineAt'>): boolean {
    const now = this.#now().getTime();
    return (
      (m.status === 'pending' && m.startsAt.getTime() <= now + START_SLACK_MS) ||
      ((RUNNING as readonly string[]).includes(m.status) && m.deadlineAt.getTime() <= now)
    );
  }

  /** Applies the start and/or the deadline if they are due. */
  async #applyDue(tx: Transaction, fx: Effects, match: MatchRow): Promise<MatchRow> {
    let current = match;
    const now = this.#now().getTime();
    if (current.status === 'pending' && current.startsAt.getTime() <= now + START_SLACK_MS) {
      current = await this.#bump(tx, current, { status: 'active' });
      await this.#event(tx, fx, current, current.seq, 'match:started', {
        wordLength: current.config.wordLength,
        maxAttempts: current.config.maxAttempts,
        deadlineAt: current.deadlineAt.toISOString(),
      });
    }
    if (current.status === 'active' && current.deadlineAt.getTime() <= now) {
      current = await this.#finish(tx, fx, current);
    }
    return current;
  }

  async #forfeit(tx: Transaction, fx: Effects, match: MatchRow, playerId: string) {
    const [me] = await tx
      .select()
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.playerId, playerId)))
      .limit(1);
    if (me?.status !== 'active' && me?.status !== 'disconnected') return;
    const now = this.#now();
    await tx
      .update(matchPlayers)
      .set({ status: 'forfeited' })
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.playerId, playerId)));
    await tx
      .update(gameSessions)
      .set({ status: 'abandoned', endedAt: now, version: sql`${gameSessions.version} + 1` })
      .where(and(eq(gameSessions.id, me.sessionId), eq(gameSessions.status, 'active')));
    const current = await this.#bump(tx, match);
    await this.#progress(tx, fx, current, playerId, me.attemptsUsed, 'forfeited');
    await this.#finishIfDone(tx, fx, current);
  }

  async #finishIfDone(tx: Transaction, fx: Effects, match: MatchRow): Promise<void> {
    if (match.status !== 'active' && match.status !== 'pending') return;
    const playing = await tx
      .select({ playerId: matchPlayers.playerId })
      .from(matchPlayers)
      .where(
        and(
          eq(matchPlayers.matchId, match.id),
          inArray(matchPlayers.status, ['active', 'disconnected']),
        ),
      )
      .limit(1);
    if (playing.length === 0) await this.#finish(tx, fx, match);
  }

  /** Ends the match: settles unfinished players, ranks (D-06), reveals the answer. */
  async #finish(tx: Transaction, fx: Effects, match: MatchRow): Promise<MatchRow> {
    const now = this.#now();
    const endedAt = now < match.deadlineAt ? now : match.deadlineAt;
    const unfinished = await tx
      .update(matchPlayers)
      .set({ status: 'failed' })
      .where(
        and(
          eq(matchPlayers.matchId, match.id),
          inArray(matchPlayers.status, ['active', 'disconnected']),
        ),
      )
      .returning({ sessionId: matchPlayers.sessionId });
    if (unfinished.length > 0) {
      await tx
        .update(gameSessions)
        .set({ status: 'expired', endedAt, version: sql`${gameSessions.version} + 1` })
        .where(
          and(
            inArray(
              gameSessions.id,
              unfinished.map((u) => u.sessionId),
            ),
            eq(gameSessions.status, 'active'),
          ),
        );
    }
    const all = await tx.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id));
    const ranked = rankPlayers(
      all.map((p) => ({
        playerId: p.playerId,
        status: p.status as RankInput['status'],
        attempts: p.attemptsUsed,
        solvedAt: p.solvedAt,
      })),
    );
    for (const r of ranked) {
      await tx
        .update(matchPlayers)
        .set({ rank: r.rank })
        .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.playerId, r.playerId)));
    }
    const stored: StoredResultEntry[] = ranked.map((r) => ({
      playerId: r.playerId,
      rank: r.rank,
      attempts: r.attempts,
      solvedAt: r.solvedAt?.toISOString() ?? null,
      status: r.status,
    }));
    const finished = await this.#bump(tx, match, { status: 'completed', endedAt, result: stored });
    await this.#o.rewards?.forMatch(tx, {
      matchId: match.id,
      startedAt: match.startsAt,
      endedAt,
      puzzleDate: puzzleDateFor(endedAt, this.#o.dailyTimeZone),
      players: ranked.map((r) => ({
        playerId: r.playerId,
        rank: r.rank,
        status: r.status,
        attemptsUsed: r.attempts,
      })),
    });
    await this.#o.achievements?.onMatch(tx, {
      matchId: match.id,
      players: ranked.map((r) => ({
        playerId: r.playerId,
        rank: r.rank,
        status: r.status,
        attemptsUsed: r.attempts,
      })),
    });
    const answer = await this.#answerOf(tx, finished);
    await this.#event(tx, fx, finished, finished.seq, 'match:ended', {
      result: await this.#resultView(tx, stored),
      answer,
    });

    // Back to the lobby for a rematch, or closed if everyone has left.
    const [room] = await tx.select().from(rooms).where(eq(rooms.id, match.roomId)).limit(1);
    if (room?.status === 'in_match') {
      const [anyone] = await tx
        .select({ playerId: roomMembers.playerId })
        .from(roomMembers)
        .where(and(eq(roomMembers.roomId, room.id), isNull(roomMembers.leftAt)))
        .limit(1);
      const status: RoomStatus = anyone === undefined ? 'closed' : 'open';
      await this.#updateRoom(tx, room.id, {
        status,
        expiresAt: new Date(now.getTime() + this.#roomIdleMs()),
      });
      fx.rooms.push({ roomId: room.id, left: [], ended: status === 'closed' });
    }
    return finished;
  }

  // ---------------------------------------------------------------------------------------
  // Helpers

  async #mutate<T>(fn: (tx: Transaction, fx: Effects) => Promise<T>): Promise<T> {
    const fx: Effects = { events: [], rooms: [] };
    const result = await this.#o.db.transaction((tx) => fn(tx, fx));
    this.#publish(fx);
    return result;
  }

  #publish(fx: Effects): void {
    try {
      if (fx.rooms.length > 0) this.#o.onRoomChanges?.(fx.rooms);
      if (fx.events.length > 0) this.#o.onEvents?.(fx.events);
    } catch {
      // Listeners log their own failures; a broadcast must not fail the request.
    }
  }

  async #lockRoom(tx: Transaction, roomId: string) {
    const [room] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for('update');
    if (room === undefined) throw new AppError('NOT_FOUND', 'Room not found');
    return room;
  }

  /** Room first, then match: the lock order used everywhere. */
  async #lockIfExists(tx: Transaction, matchId: string): Promise<MatchRow | undefined> {
    const [peek] = await tx
      .select({ roomId: matches.roomId })
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    if (peek === undefined) return undefined;
    await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, peek.roomId)).for('update');
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update');
    return match;
  }

  async #lock(tx: Transaction, matchId: string): Promise<MatchRow> {
    const match = await this.#lockIfExists(tx, matchId);
    if (match === undefined) throw new AppError('NOT_FOUND', 'Match not found');
    return match;
  }

  async #player(tx: Transaction, matchId: string, playerId: string): Promise<PlayerRow> {
    const [me] = await tx
      .select()
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, matchId), eq(matchPlayers.playerId, playerId)))
      .limit(1);
    if (me === undefined) throw new AppError('NOT_FOUND', 'Match not found');
    return me;
  }

  async #replay(
    tx: Transaction,
    sessionId: string,
    clientGuessId: string,
  ): Promise<MatchGuessResultPayload | undefined> {
    const [previous] = await tx
      .select({ attemptNo: guesses.attemptNo, feedback: guesses.feedback })
      .from(guesses)
      .where(and(eq(guesses.sessionId, sessionId), eq(guesses.clientGuessId, clientGuessId)))
      .limit(1);
    if (previous === undefined) return undefined;
    const [session] = await tx
      .select({ status: gameSessions.status, attemptsUsed: gameSessions.attemptsUsed })
      .from(gameSessions)
      .where(eq(gameSessions.id, sessionId));
    // The guess that ended the session made it won/lost; a deadline or forfeit came later.
    const decided =
      previous.attemptNo === session?.attemptsUsed &&
      (session.status === 'won' || session.status === 'lost');
    return {
      attemptNo: previous.attemptNo,
      feedback: previous.feedback,
      status: decided ? playerStatusOf(session.status) : 'active',
    };
  }

  /** One state transition: `seq + 1` (and any other fields) on the locked match row. */
  async #bump(
    tx: Transaction,
    match: MatchRow,
    set: Partial<Pick<MatchRow, 'status' | 'endedAt' | 'result'>> = {},
  ): Promise<MatchRow> {
    const [updated] = await tx
      .update(matches)
      .set({ ...set, seq: sql`${matches.seq} + 1`, version: sql`${matches.version} + 1` })
      .where(eq(matches.id, match.id))
      .returning();
    if (updated === undefined) throw new Error('match vanished under lock');
    return updated;
  }

  async #updateRoom(
    tx: Transaction,
    roomId: string,
    set: { status: RoomStatus; expiresAt: Date },
  ): Promise<void> {
    await tx
      .update(rooms)
      .set({ ...set, seq: sql`${rooms.seq} + 1` })
      .where(eq(rooms.id, roomId));
  }

  #roomIdleMs(): number {
    return this.#o.roomIdleTtlSeconds * 1000;
  }

  /** Stores a room-wide event at `seq` and queues it for broadcast. */
  async #event(
    tx: Transaction,
    fx: Effects,
    match: MatchRow,
    seq: number,
    event: 'match:countdown' | 'match:started' | 'match:progress' | 'match:ended',
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(matchEvents).values({
      matchId: match.id,
      seq,
      type: event.slice('match:'.length),
      // The log keeps attempt counts and statuses only; the answer stays in `matches`.
      payload: event === 'match:ended' ? { result: payload['result'] } : payload,
    });
    fx.events.push({ to: 'room', roomId: match.roomId, matchId: match.id, seq, event, payload });
  }

  async #progress(
    tx: Transaction,
    fx: Effects,
    match: MatchRow,
    playerId: string,
    attemptsUsed: number,
    status: MatchPlayerStatus,
  ): Promise<void> {
    const [player] = await tx
      .select({ handle: players.publicHandle })
      .from(players)
      .where(eq(players.id, playerId));
    await this.#event(tx, fx, match, match.seq, 'match:progress', {
      playerHandle: player?.handle ?? '',
      attemptsUsed,
      status,
    });
  }

  async #answerOf(db: Db, match: Pick<MatchRow, 'answerWordId'>): Promise<string> {
    const [row] = await db
      .select({ word: words.word })
      .from(words)
      .where(eq(words.id, match.answerWordId));
    if (row === undefined) throw new Error('match answer word missing');
    return row.word;
  }

  async #resultView(db: Db, stored: StoredResultEntry[]): Promise<MatchResultEntry[]> {
    const ids = stored.map((s) => s.playerId);
    const handles =
      ids.length === 0
        ? []
        : await db
            .select({ id: players.id, handle: players.publicHandle })
            .from(players)
            .where(inArray(players.id, ids));
    return stored.map((s) => ({
      handle: handles.find((h) => h.id === s.playerId)?.handle ?? '',
      rank: s.rank,
      attempts: s.attempts,
      solvedAt: s.solvedAt,
      status: s.status,
    }));
  }

  /**
   * A fresh answer: same exclusions as practice (daily words around today), and no word
   * this room has already played, so a rematch never repeats.
   */
  async #pickAnswer(
    tx: Transaction,
    roomId: string,
    gameId: string,
    language: string,
    wordLength: number,
  ): Promise<string> {
    const today = puzzleDateFor(this.#now(), this.#o.dailyTimeZone);
    const daily = await tx
      .select({ word: words.word })
      .from(dailyChallenges)
      .innerJoin(words, eq(words.id, dailyChallenges.wordId))
      .where(
        and(
          eq(dailyChallenges.gameId, gameId),
          eq(dailyChallenges.language, language),
          inArray(dailyChallenges.puzzleDate, practiceExcludedDates(today)),
        ),
      );
    const played = await tx
      .select({ word: words.word })
      .from(matches)
      .innerJoin(words, eq(words.id, matches.answerWordId))
      .where(eq(matches.roomId, roomId));
    const pick = pickPracticeWord(
      this.#o.wordSets.answers(language, wordLength),
      new Set([...daily, ...played].map((w) => w.word)),
    );
    if (pick === undefined)
      throw new AppError('MAINTENANCE', 'Matches are not available right now');
    return pick.id;
  }

  async #view(db: Db, playerId: string, matchId: string): Promise<MatchView> {
    const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
    if (match === undefined) throw new AppError('NOT_FOUND', 'Match not found');
    const all = await db
      .select({
        playerId: matchPlayers.playerId,
        sessionId: matchPlayers.sessionId,
        status: matchPlayers.status,
        attemptsUsed: matchPlayers.attemptsUsed,
        handle: players.publicHandle,
      })
      .from(matchPlayers)
      .innerJoin(players, eq(players.id, matchPlayers.playerId))
      .where(eq(matchPlayers.matchId, matchId))
      .orderBy(asc(players.publicHandle));
    const me = all.find((p) => p.playerId === playerId);
    if (me === undefined) throw new AppError('NOT_FOUND', 'Match not found');
    const mine = await db
      .select({ attemptNo: guesses.attemptNo, guess: guesses.guess, feedback: guesses.feedback })
      .from(guesses)
      .where(eq(guesses.sessionId, me.sessionId))
      .orderBy(asc(guesses.attemptNo));
    const completed = match.status === 'completed';
    return {
      id: match.id,
      roomId: match.roomId,
      gameId: match.gameId,
      status: match.status,
      seq: match.seq,
      wordLength: match.config.wordLength,
      maxAttempts: match.config.maxAttempts,
      startsAt: match.startsAt.toISOString(),
      deadlineAt: match.deadlineAt.toISOString(),
      ...(match.endedAt !== null && { endedAt: match.endedAt.toISOString() }),
      players: all.map((p) => ({
        handle: p.handle,
        attemptsUsed: p.attemptsUsed,
        status: p.status,
      })),
      me: {
        status: me.status,
        guesses: mine,
        attemptsLeft: match.config.maxAttempts - me.attemptsUsed,
      },
      ...(completed &&
        match.result !== null && {
          result: await this.#resultView(db, match.result),
          answer: await this.#answerOf(db, match),
        }),
    };
  }
}
