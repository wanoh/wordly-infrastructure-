import { ApiError } from '@wordplay/api-client';
import { QueryClient } from '@tanstack/react-query';
import { authStore } from '../auth/store';

/** Client errors (4xx) are answers, not blips: never retried. */
function shouldRetry(failures: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status < 500) return false;
  return failures < 2;
}

/** One cache for the app (MiniPay PRD §2: TanStack Query for server state). */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: shouldRetry, refetchOnWindowFocus: true },
    mutations: { retry: false },
  },
});

// Cached server state belongs to one player: drop it when someone else signs in or the
// player signs out (account switch in MiniPay, PRD §3).
let lastHandle: string | undefined;
authStore.subscribe(() => {
  const state = authStore.get();
  if (state.status === 'signed_out') {
    lastHandle = undefined;
    queryClient.clear();
  } else if (state.status === 'authenticated' && state.player.handle !== lastHandle) {
    if (lastHandle !== undefined) queryClient.clear();
    lastHandle = state.player.handle;
  }
});
