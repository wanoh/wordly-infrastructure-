'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { gameKeys } from './games';
import { queryClient } from './query';

export const subscriptionKeys = {
  plans: ['subscription-plans'] as const,
  mine: ['my-subscription'] as const,
};

/** Public: the comparison is shown before sign-in too. */
export function usePlans() {
  return useQuery({ queryKey: subscriptionKeys.plans, queryFn: () => api().listPlans() });
}

export function useMySubscription(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: subscriptionKeys.mine,
    queryFn: () => api().getMySubscription(),
    enabled: options.enabled ?? true,
  });
}

/** After a pass changes (paid, reminders stopped): reread what shows it. */
export function refreshPass(): void {
  void queryClient.invalidateQueries({ queryKey: subscriptionKeys.mine });
  void queryClient.invalidateQueries({ queryKey: gameKeys.entitlements });
}
