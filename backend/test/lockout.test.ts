import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { RedisLockout } from '../src/http/lockout.ts';

const policy = { maxFailures: 2, lockSeconds: 900 };

function chain(keys: string[], exec: () => Promise<unknown>) {
  const record = (key: string) => {
    keys.push(key);
    return pipeline;
  };
  const pipeline = { pttl: record, incr: record, expire: record, set: record, del: record, exec };
  return pipeline;
}

describe('RedisLockout', () => {
  it('fails open (not locked) and reports when Redis errors', async () => {
    const failing = {
      multi: () => chain([], () => Promise.reject(new Error('connection lost'))),
    } as unknown as Redis;
    const onError = vi.fn();
    const lockout = new RedisLockout(failing, 's'.repeat(32), policy, onError);
    await expect(lockout.lockedFor('b', ['ip:1.2.3.4'])).resolves.toBe(0);
    await expect(lockout.recordFailure('b', ['ip:1.2.3.4'])).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('never puts the raw key in Redis', async () => {
    const keys: string[] = [];
    const recording = {
      multi: () => chain(keys, () => Promise.resolve([[null, 5]])),
    } as unknown as Redis;
    const lockout = new RedisLockout(recording, 's'.repeat(32), policy);
    await lockout.lockedFor('b', ['ip:203.0.113.9']);
    await lockout.recordFailure('b', ['ip:203.0.113.9']);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).not.toContain('203.0.113.9');
  });
});
