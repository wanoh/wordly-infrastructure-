import type { LifecycleResult } from './subscription.service.ts';

export interface LifecycleDeps {
  subscriptions: { runLifecycle(): Promise<LifecycleResult> };
  /** Drops a player's cached entitlements (Redis, 60 s). */
  invalidate(playerId: string): Promise<void>;
  /** Unequips subscription cosmetics whose collection the player no longer has. */
  unequipLapsed?: () => Promise<number>;
  onError?: (err: unknown, playerId: string) => void;
}

/**
 * The hourly `subscriptions.lifecycle` job (Backend PRD §11; M6-2): moves passes along in
 * time and flags reminders, drops the cache of every player whose pass changed (so gates
 * follow at once rather than within 60 s), then unequips items a lapsed pass opened.
 */
export async function runSubscriptionLifecycle(
  deps: LifecycleDeps,
): Promise<Record<string, number>> {
  const r = await deps.subscriptions.runLifecycle();
  for (const playerId of r.players) {
    // A failed drop only delays the change until the cache entry expires.
    await deps.invalidate(playerId).catch((err: unknown) => {
      deps.onError?.(err, playerId);
    });
  }
  const unequipped =
    r.expired + r.activated > 0 && deps.unequipLapsed ? await deps.unequipLapsed() : 0;
  return {
    players: r.players.length,
    expired: r.expired,
    graced: r.graced,
    activated: r.activated,
    reminded: r.reminded,
    unequipped,
  };
}
