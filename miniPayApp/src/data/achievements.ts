'use client';

import type { MyAchievementsResponse, OnchainPublishView } from '@wordplay/schemas';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryClient } from './query';

export const achievementKeys = {
  catalogue: ['achievements'] as const,
  mine: ['my-achievements'] as const,
};

/** The catalogue is server config (cached 5 min by the API too). */
export function useAchievementCatalogue() {
  return useQuery({
    queryKey: achievementKeys.catalogue,
    queryFn: () => api().getAchievements(),
    staleTime: 5 * 60_000,
  });
}

/** My awards with their attestation status, and my on-chain publishing state. */
export function useMyAchievements() {
  return useQuery({
    queryKey: achievementKeys.mine,
    queryFn: () => api().getMyAchievements(),
  });
}

/**
 * `PUT /me/consents/onchain`. The answer is the new publishing state; the awards are
 * re-read because granting queues them and withdrawing skips the unsent ones.
 */
export async function setOnchainConsent(granted: boolean): Promise<OnchainPublishView> {
  const onchain = await api().setOnchainConsent({ body: { granted } });
  queryClient.setQueryData<MyAchievementsResponse>(achievementKeys.mine, (prev) =>
    prev === undefined ? prev : { ...prev, onchain },
  );
  void queryClient.invalidateQueries({ queryKey: achievementKeys.mine });
  return onchain;
}
