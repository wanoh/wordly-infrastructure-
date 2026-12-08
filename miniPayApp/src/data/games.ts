'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryClient } from './query';

export const gameKeys = {
  games: ['games'] as const,
  entitlements: ['entitlements'] as const,
  stats: (gameId: string) => ['stats', gameId] as const,
  today: (gameId: string, language: string | undefined) =>
    ['today', gameId, language ?? null] as const,
  active: ['sessions', 'active'] as const,
  recent: ['sessions', 'recent'] as const,
};

/** Results shown on the home screen. */
const RECENT_LIMIT = '5';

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

/** Today's puzzle for a game: date, next reset and whether this player has finished it. */
export function useTodayChallenge(gameId: string | undefined, language: string | undefined) {
  return useQuery({
    queryKey: gameKeys.today(gameId ?? '', language),
    queryFn: () =>
      api().getTodayChallenge({
        query: { gameId: gameId ?? '', ...(language !== undefined && { language }) },
      }),
    enabled: gameId !== undefined,
  });
}

export function useStats(gameId: string | undefined) {
  return useQuery({
    queryKey: gameKeys.stats(gameId ?? ''),
    queryFn: () => api().getMyStats({ query: { gameId: gameId ?? '' } }),
    enabled: gameId !== undefined,
  });
}

/** Open puzzles to resume. */
export function useActiveSessions() {
  return useQuery({
    queryKey: gameKeys.active,
    queryFn: async () => (await api().getActiveSessions()).sessions,
  });
}

export function useRecentResults() {
  return useQuery({
    queryKey: gameKeys.recent,
    queryFn: async () =>
      (await api().getRecentResults({ query: { limit: RECENT_LIMIT } })).sessions,
  });
}

/** A puzzle started or ended: what the home screen shows is out of date. */
export function invalidateProgress(gameId: string | undefined): void {
  const keys: (readonly string[])[] = [
    gameKeys.active,
    gameKeys.recent,
    ['today'],
    gameKeys.entitlements,
  ];
  if (gameId !== undefined) keys.push(gameKeys.stats(gameId));
  for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
}
