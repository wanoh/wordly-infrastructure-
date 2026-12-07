'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

export const gameKeys = {
  games: ['games'] as const,
  entitlements: ['entitlements'] as const,
  stats: (gameId: string) => ['stats', gameId] as const,
};

/** Public catalogue; changes only when an admin edits games. */
export function useGames() {
  return useQuery({
    queryKey: gameKeys.games,
    queryFn: () => api().getGames(),
    staleTime: 10 * 60_000,
  });
}

/** Plan features and today's usage (e.g. practice puzzles left). */
export function useEntitlements() {
  return useQuery({ queryKey: gameKeys.entitlements, queryFn: () => api().getEntitlements() });
}
