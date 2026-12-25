import { z } from 'zod';
import { RewardGrantView } from './economy.js';
import { PlanId, StatsLevel } from './features.js';
import { FeedbackWire, IsoDateTime, Uuid } from './primitives.js';

export const GAME_MODES = ['daily', 'practice', 'match'] as const;
export const GameMode = z.enum(GAME_MODES);
export type GameMode = z.output<typeof GameMode>;

export const GameId = z.string().regex(/^[a-z0-9_]{2,32}$/u, 'Unknown game');

/** Public catalogue entry (`GET /v1/games`, Backend PRD §5.3). */
export const GameSummary = z.object({
  id: GameId,
  name: z.string().min(1),
  wordLength: z.int().min(3).max(10),
  maxAttempts: z.int().min(1).max(10),
  modes: z.array(GameMode),
  minTier: PlanId,
  languages: z.array(z.string().min(2)).min(1),
});
export type GameSummary = z.output<typeof GameSummary>;

export const GamesResponse = z.object({ games: z.array(GameSummary) });
export type GamesResponse = z.output<typeof GamesResponse>;

/** `GET /v1/challenges/today?gameId=&language=`. Language defaults to the game's first. */
export const TodayChallengeQuery = z.object({
  gameId: GameId,
  language: z.string().min(2).max(8).optional(),
});
export type TodayChallengeQuery = z.output<typeof TodayChallengeQuery>;

/** Never contains the answer (LOOPHOLES L12). `Cache-Control: private, no-store`. */
export const TodayChallengeResponse = z.object({
  challengeId: Uuid,
  puzzleDate: z.iso.date(),
  wordLength: z.int(),
  maxAttempts: z.int(),
  nextResetAt: IsoDateTime,
  /** False when not signed in. */
  played: z.boolean(),
});
export type TodayChallengeResponse = z.output<typeof TodayChallengeResponse>;

// ---------------------------------------------------------------------------------------
// Sessions & guesses (Backend PRD §5.3). The answer appears only once a session is over.

export const GAME_SESSION_STATUSES = ['active', 'won', 'lost', 'expired', 'abandoned'] as const;
export const GameSessionStatus = z.enum(GAME_SESSION_STATUSES);
export type GameSessionStatus = z.output<typeof GameSessionStatus>;

/** Modes a player can start over REST. Match sessions are created by the match service. */
export const SoloMode = z.enum(['daily', 'practice']);
export type SoloMode = z.output<typeof SoloMode>;

/** `POST /v1/sessions` (requires `Idempotency-Key`). Language defaults to the game's first. */
export const CreateGameSessionRequest = z.strictObject({
  gameId: GameId,
  mode: SoloMode,
  language: z.string().min(2).max(8).optional(),
});
export type CreateGameSessionRequest = z.output<typeof CreateGameSessionRequest>;

export const GuessView = z.object({
  attemptNo: z.int().min(1),
  guess: z.string().regex(/^[A-Z]+$/u),
  feedback: FeedbackWire,
});
export type GuessView = z.output<typeof GuessView>;

export const GameSessionView = z.object({
  id: Uuid,
  gameId: GameId,
  mode: GameMode,
  language: z.string().min(2),
  /** Daily sessions only. */
  puzzleDate: z.iso.date().optional(),
  wordLength: z.int(),
  maxAttempts: z.int(),
  status: GameSessionStatus,
  guesses: z.array(GuessView),
  attemptsLeft: z.int().min(0),
  startedAt: IsoDateTime,
  endedAt: IsoDateTime.optional(),
  /** Daily sessions end at the next reset. */
  expiresAt: IsoDateTime.optional(),
  /** Present only when `status` is not `active` (LOOPHOLES L12). */
  answer: z
    .string()
    .regex(/^[A-Z]+$/u)
    .optional(),
});
export type GameSessionView = z.output<typeof GameSessionView>;

export const ActiveGameSessionsResponse = z.object({ sessions: z.array(GameSessionView) });
export type ActiveGameSessionsResponse = z.output<typeof ActiveGameSessionsResponse>;

/** Most results `GET /v1/sessions/recent` returns. */
export const RECENT_RESULTS_MAX = 20;

/** `limit` stays a digit string (query values are strings on the wire); 1…max. */
export const RecentResultsQuery = z.object({
  limit: z
    .string()
    .regex(/^[1-9][0-9]?$/u)
    .refine((v) => Number(v) <= RECENT_RESULTS_MAX, `At most ${String(RECENT_RESULTS_MAX)}`)
    .optional(),
});
export type RecentResultsQuery = z.output<typeof RecentResultsQuery>;

/**
 * One finished daily or practice session for "recent results". Outcome only: no guesses
 * and no answer, so a list on screen never gives a puzzle away.
 */
export const RecentResult = z.object({
  id: Uuid,
  gameId: GameId,
  mode: SoloMode,
  /** Daily sessions only. */
  puzzleDate: z.iso.date().optional(),
  status: GameSessionStatus.exclude(['active']),
  attemptsUsed: z.int().min(0),
  maxAttempts: z.int(),
  endedAt: IsoDateTime,
});
export type RecentResult = z.output<typeof RecentResult>;

/** Newest first, within the plan's `history.days` window. `Cache-Control: private, no-store`. */
export const RecentResultsResponse = z.object({ sessions: z.array(RecentResult) });
export type RecentResultsResponse = z.output<typeof RecentResultsResponse>;

/** Raw input is normalized server-side by the game engine. */
export const GuessRequest = z.strictObject({
  guess: z.string().min(1).max(32),
  clientGuessId: Uuid,
});
export type GuessRequest = z.output<typeof GuessRequest>;

/** Daily-mode statistics. Streaks count consecutive puzzle dates won (D-07 timezone). */
export const StatsView = z.object({
  gameId: GameId,
  level: StatsLevel,
  played: z.int().min(0),
  won: z.int().min(0),
  currentStreak: z.int().min(0),
  maxStreak: z.int().min(0),
  lastDailyDate: z.iso.date().optional(),
  /** `advanced`/`expanded` only: wins by attempts used, index 0 = solved in 1. */
  guessDistribution: z.array(z.int().min(0)).optional(),
});
export type StatsView = z.output<typeof StatsView>;

export const StatsQuery = z.object({ gameId: GameId });
export type StatsQuery = z.output<typeof StatsQuery>;

export const GuessResponse = z.object({
  attemptNo: z.int().min(1),
  feedback: FeedbackWire,
  status: GameSessionStatus,
  attemptsLeft: z.int().min(0),
  /** Present only when this guess ended the session. */
  answer: z
    .string()
    .regex(/^[A-Z]+$/u)
    .optional(),
  /** Daily sessions, when this guess ended the session. */
  stats: StatsView.optional(),
  /** Gems this guess earned (daily completion, streak milestones); absent when none. */
  rewards: z.array(RewardGrantView).optional(),
});
export type GuessResponse = z.output<typeof GuessResponse>;
