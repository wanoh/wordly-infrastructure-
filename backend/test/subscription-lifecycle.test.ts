import { describe, expect, it, vi } from 'vitest';
import { runSubscriptionLifecycle } from '../src/modules/subscriptions/lifecycle.ts';
import type { LifecycleResult } from '../src/modules/subscriptions/subscription.service.ts';

const result = (over: Partial<LifecycleResult> = {}): LifecycleResult => ({
  players: [],
  expired: 0,
  graced: 0,
  activated: 0,
  reminded: 0,
  ...over,
});

describe('runSubscriptionLifecycle', () => {
  it('drops the cache of every changed player, then unequips after an expiry', async () => {
    const invalidate = vi.fn(() => Promise.resolve());
    const unequipLapsed = vi.fn(() => Promise.resolve(2));
    const out = await runSubscriptionLifecycle({
      subscriptions: {
        runLifecycle: () =>
          Promise.resolve(result({ players: ['a', 'b'], expired: 1, graced: 1, reminded: 3 })),
      },
      invalidate,
      unequipLapsed,
    });
    expect(invalidate.mock.calls).toEqual([['a'], ['b']]);
    expect(unequipLapsed).toHaveBeenCalledOnce();
    expect(out).toEqual({
      players: 2,
      expired: 1,
      graced: 1,
      activated: 0,
      reminded: 3,
      unequipped: 2,
    });
  });

  it('skips the unequip sweep when nothing ended, and survives a cache error', async () => {
    const unequipLapsed = vi.fn(() => Promise.resolve(0));
    const onError = vi.fn();
    const out = await runSubscriptionLifecycle({
      subscriptions: { runLifecycle: () => Promise.resolve(result({ players: ['a'], graced: 1 })) },
      invalidate: () => Promise.reject(new Error('redis down')),
      unequipLapsed,
      onError,
    });
    expect(unequipLapsed).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(out['graced']).toBe(1);
  });
});
