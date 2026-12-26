import { z } from 'zod';
import { GameId, GuessRequest, GuessView } from './games.js';
import { FeedbackWire, IsoDateTime, Uuid } from './primitives.js';

// ---------------------------------------------------------------------------------------
// Head-to-head matches (General PRD §7.3, Backend PRD §4.3 / §8). The answer appears only
// in `match:ended` and in a completed match's view.

export const MATCH_STATUSES = ['pending', 'active', 'completed', 'aborted'] as const;
export const MatchStatus = z.enum(MATCH_STATUSES);
export type MatchStatus = z.output<typeof MatchStatus>;

export const MATCH_PLAYER_STATUSES = [
  'active',
  'solved',
  'failed',
  'disconnected',
  'forfeited',
] as const;
export const MatchPlayerStatus = z.enum(MATCH_PLAYER_STATUSES);
export type MatchPlayerStatus = z.output<typeof MatchPlayerStatus>;

const Answer = z.string().regex(/^[A-Z]+$/u);

/** One line of the final ranking (D-06). */
export const MatchResultEntry = z.object({
  handle: z.string().min(1),
  rank: z.int().min(1),
  attempts: z.int().min(0),
  /** Server-received time of the solving guess; null when the player did not solve. */
  solvedAt: IsoDateTime.nullable(),
  status: MatchPlayerStatus,
});
export type MatchResultEntry = z.output<typeof MatchResultEntry>;

/** What every player sees of another player while a match runs: no letters, no colours. */
export const MatchPlayerProgress = z.object({
  handle: z.string().min(1),
  attemptsUsed: z.int().min(0),
  status: MatchPlayerStatus,
});
export type MatchPlayerProgress = z.output<typeof MatchPlayerProgress>;

/**
 * Authoritative snapshot (`match:resync` ack and `GET /v1/matches/:id`): the caller's own
 * guesses, everyone's public progress, and the result and answer once completed.
 */
export const MatchView = z.object({
  id: Uuid,
  roomId: Uuid,
  gameId: GameId,
  status: MatchStatus,
  /** Match sequence number; events with a lower or equal seq are already reflected here. */
  seq: z.int().min(0),
  wordLength: z.int(),
  maxAttempts: z.int(),
  startsAt: IsoDateTime,
  deadlineAt: IsoDateTime,
  endedAt: IsoDateTime.optional(),
  players: z.array(MatchPlayerProgress),
  me: z.object({
    status: MatchPlayerStatus,
    guesses: z.array(GuessView),
    attemptsLeft: z.int().min(0),
  }),
  /** Completed matches only. */
  result: z.array(MatchResultEntry).optional(),
  /** Completed matches only. */
  answer: Answer.optional(),
});
export type MatchView = z.output<typeof MatchView>;

// Client → server ------------------------------------------------------------------------

/** `match:start {roomId}`: host only, room full and everyone ready. */
export const MatchStartEvent = z.strictObject({ roomId: Uuid });
export type MatchStartEvent = z.output<typeof MatchStartEvent>;

/** `match:guess {matchId, clientGuessId, guess}`. */
export const MatchGuessEvent = GuessRequest.extend({ matchId: Uuid });
export type MatchGuessEvent = z.output<typeof MatchGuessEvent>;

/** `match:resync {matchId, lastSeq}`. */
export const MatchResyncEvent = z.strictObject({
  matchId: Uuid,
  lastSeq: z.int().min(0),
});
export type MatchResyncEvent = z.output<typeof MatchResyncEvent>;

/** Ack data of `match:start`. */
export const MatchStartAck = z.object({ matchId: Uuid, startsAt: IsoDateTime });
export type MatchStartAck = z.output<typeof MatchStartAck>;

// Server → client payloads -----------------------------------------------------------------

export const MatchCountdownPayload = z.object({ startsAt: IsoDateTime });
export type MatchCountdownPayload = z.output<typeof MatchCountdownPayload>;

export const MatchStartedPayload = z.object({
  wordLength: z.int(),
  maxAttempts: z.int(),
  deadlineAt: IsoDateTime,
});
export type MatchStartedPayload = z.output<typeof MatchStartedPayload>;

/** Guesser only (also the `match:guess` ack). Never carries the answer. */
export const MatchGuessResultPayload = z.object({
  attemptNo: z.int().min(1),
  feedback: FeedbackWire,
  status: MatchPlayerStatus,
});
export type MatchGuessResultPayload = z.output<typeof MatchGuessResultPayload>;

/** Everyone in the room: attempts and status only (no letters, no feedback). */
export const MatchProgressPayload = z.object({
  playerHandle: z.string().min(1),
  attemptsUsed: z.int().min(0),
  status: MatchPlayerStatus,
});
export type MatchProgressPayload = z.output<typeof MatchProgressPayload>;

export const MatchEndedPayload = z.object({
  result: z.array(MatchResultEntry),
  answer: Answer,
});
export type MatchEndedPayload = z.output<typeof MatchEndedPayload>;

// ---------------------------------------------------------------------------------------
// Match history (Backend PRD §5.3 `GET /matches/history`): ended matches within the
// plan's `history.days`, newest first, by opaque cursor. Outcome only, no answers.

export const MATCH_HISTORY_DEFAULT = 20;
export const MATCH_HISTORY_MAX = 50;

export const MatchHistoryQuery = z.object({
  /** `nextCursor` from the previous page. */
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,200}$/u)
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]?$/u)
    .refine((v) => Number(v) <= MATCH_HISTORY_MAX, `At most ${String(MATCH_HISTORY_MAX)}`)
    .optional(),
});
export type MatchHistoryQuery = z.output<typeof MatchHistoryQuery>;

export const MatchHistoryItem = z.object({
  id: Uuid,
  roomId: Uuid,
  gameId: GameId,
  status: MatchStatus.extract(['completed', 'aborted']),
  endedAt: IsoDateTime,
  /** Completed matches only. */
  rank: z.int().min(1).nullable(),
  myStatus: MatchPlayerStatus,
  attemptsUsed: z.int().min(0),
  maxAttempts: z.int(),
  /** Other players' public handles. */
  opponents: z.array(z.string().min(1)),
});
export type MatchHistoryItem = z.output<typeof MatchHistoryItem>;

/** `Cache-Control: private, no-store`. */
export const MatchHistoryResponse = z.object({
  matches: z.array(MatchHistoryItem),
  /** `null` on the last page. */
  nextCursor: z.string().nullable(),
  /** The plan's `history.days` that bounded this page. */
  windowDays: z.int().min(1),
});
export type MatchHistoryResponse = z.output<typeof MatchHistoryResponse>;
