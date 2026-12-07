import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { RedisRateLimiter } from '../src/http/rate-limit.ts';

describe('RedisRateLimiter', () => {
  it('fails open (allows) and reports when Redis errors', async () => {
    const failing = {
      multi: () => ({
        incr() {
          return this;
        },
        pexpire() {
          return this;
        },
        exec: () => Promise.reject(new Error('connection lost')),
      }),
    } as unknown as Redis;
    const onError = vi.fn();
    const limiter = new RedisRateLimiter(failing, 's'.repeat(32), onError);
    await expect(limiter.hit('b', 'k', 1, 60)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(onError).toHaveBeenCalledOnce();
  });

  it('never puts the raw key in Redis', async () => {
    const keys: string[] = [];
    const recording = {
      multi: () => ({
        incr(key: string) {
          keys.push(key);
          return this;
        },
        pexpire() {
          return this;
        },
        exec: () => Promise.resolve([[null, 1]]),
      }),
    } as unknown as Redis;
    const limiter = new RedisRateLimiter(recording, 's'.repeat(32));
    const result = await limiter.hit('ip', '203.0.113.7', 5, 60);
    expect(result.allowed).toBe(true);
    expect(keys[0]).toMatch(/^rl:ip:\d+:[A-Za-z0-9_-]{43}$/);
    expect(keys[0]).not.toContain('203.0.113.7');
  });
});
