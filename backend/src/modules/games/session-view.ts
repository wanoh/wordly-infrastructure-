import type {
  GameMode,
  GameSessionStatus,
  GameSessionView,
  GuessResponse,
  GuessView,
  StatsLevel,
  StatsView,
} from '@wordplay/schemas';
import { currentStreakOn, type StatsProjection } from './stats.ts';

export interface SessionRecord {
  id: string;
  gameId: string;
  mode: GameMode;
  language: string;
  puzzleDate: string | null;
  wordLength: number;
  maxAttempts: number;
  status: GameSessionStatus;
  attemptsUsed: number;
  startedAt: Date;
  endedAt: Date | null;
  expiresAt: Date | null;
}

/** The only place an answer may enter a DTO: never while the session is active (L12). */
const revealed = (status: GameSessionStatus, answer: string) =>
  status === 'active' ? {} : { answer };

export function toGameSessionView(
  s: SessionRecord,
  guesses: readonly GuessView[],
  answer: string,
): GameSessionView {
  return {
    id: s.id,
    gameId: s.gameId,
    mode: s.mode,
    language: s.language,
    ...(s.puzzleDate !== null && { puzzleDate: s.puzzleDate }),
    wordLength: s.wordLength,
    maxAttempts: s.maxAttempts,
    status: s.status,
    guesses: guesses.map((g) => ({ attemptNo: g.attemptNo, guess: g.guess, feedback: g.feedback })),
    attemptsLeft: s.maxAttempts - s.attemptsUsed,
    startedAt: s.startedAt.toISOString(),
    ...(s.endedAt !== null && { endedAt: s.endedAt.toISOString() }),
    ...(s.expiresAt !== null && { expiresAt: s.expiresAt.toISOString() }),
    ...revealed(s.status, answer),
  };
}

export function toGuessResponse(
  guess: { attemptNo: number; feedback: string },
  after: { status: GameSessionStatus; attemptsUsed: number; maxAttempts: number },
  answer: string,
  stats?: StatsView,
): GuessResponse {
  return {
    attemptNo: guess.attemptNo,
    feedback: guess.feedback,
    status: after.status,
    attemptsLeft: after.maxAttempts - after.attemptsUsed,
    ...revealed(after.status, answer),
    ...(stats !== undefined && after.status !== 'active' && { stats }),
  };
}

export function toStatsView(
  gameId: string,
  p: StatsProjection,
  level: StatsLevel,
  today: string,
): StatsView {
  return {
    gameId,
    level,
    played: p.played,
    won: p.won,
    currentStreak: currentStreakOn(p, today),
    maxStreak: p.maxStreak,
    ...(p.lastDailyDate !== null && { lastDailyDate: p.lastDailyDate }),
    ...(level === 'advanced' && { guessDistribution: p.guessDistribution }),
  };
}
