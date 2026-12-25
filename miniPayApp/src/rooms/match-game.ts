import type { GameSummary } from '@wordplay/schemas';

/** The first active game with head-to-head (server catalogue: config, not code). */
export function pickMatchGame(games: readonly GameSummary[]): GameSummary | undefined {
  return games.find((g) => g.modes.includes('match'));
}
