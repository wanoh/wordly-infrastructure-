import { z } from 'zod';
import { PlanId } from './features.js';
import { IsoDateTime, Uuid } from './primitives.js';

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
