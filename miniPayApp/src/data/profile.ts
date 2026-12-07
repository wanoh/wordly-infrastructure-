'use client';

import type { ProfileView } from '@wordplay/schemas';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryClient } from './query';

export const keys = {
  profile: ['profile'] as const,
  consents: ['consents'] as const,
  profileOptions: ['profile-options'] as const,
  player: (handle: string) => ['player', handle] as const,
};

export function useProfile(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: keys.profile,
    queryFn: () => api().getProfile(),
    enabled: options.enabled ?? true,
  });
}

export function useConsents() {
  return useQuery({ queryKey: keys.consents, queryFn: () => api().getConsents() });
}

/** Server config; changes only with a deploy. */
export function useProfileOptions() {
  return useQuery({
    queryKey: keys.profileOptions,
    queryFn: () => api().getProfileOptions(),
    staleTime: Infinity,
  });
}

export function usePlayer(handle: string | undefined) {
  return useQuery({
    queryKey: keys.player(handle ?? ''),
    queryFn: () => api().getPlayer({ params: { handle: handle ?? '' } }),
    enabled: handle !== undefined && handle.length > 0,
  });
}

/** After a successful PATCH, the response is the new profile. */
export function storeProfile(profile: ProfileView): void {
  queryClient.setQueryData(keys.profile, profile);
}
