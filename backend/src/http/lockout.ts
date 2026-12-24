import { createHmac } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface LockoutPolicy {
  /** Failures that trigger a lock. */
  maxFailures: number;
  /** Failures are counted over this window, and a lock lasts this long. */
  lockSeconds: number;
}

export interface Lockout {
  /** Seconds left on the longest lock among `keys`, or 0 when none is locked. */
  lockedFor(bucket: string, keys: readonly string[]): Promise<number>;
  /** Counts one failure for each key; locks every key that reaches the limit. */
  recordFailure(bucket: string, keys: readonly string[]): Promise<void>;
}

/**
 * Failure lockout shared by every API node (Backend PRD §14: room join by code locks for
 * 15 min after 20 failures). Successes do not reset the count, so interleaving valid codes
 * does not buy more guesses. Keys are HMAC'd like rate-limit keys (no raw IPs in Redis).
 * Fails open when Redis is unavailable, like the rate limiter.
 */
export class RedisLockout implements Lockout {
  readonly #redis: Redis;
  readonly #secret: string;
  readonly #policy: LockoutPolicy;
  readonly #onError: (err: unknown) => void;

  constructor(
    redis: Redis,
    secret: string,
    policy: LockoutPolicy,
    onError: (err: unknown) => void = () => undefined,
  ) {
    this.#redis = redis;
    this.#secret = secret;
    this.#policy = policy;
    this.#onError = onError;
  }

  #digest(bucket: string, key: string): string {
    return createHmac('sha256', this.#secret).update(`lo:${bucket}:${key}`).digest('base64url');
  }

  async lockedFor(bucket: string, keys: readonly string[]): Promise<number> {
    if (keys.length === 0) return 0;
    try {
      const pipeline = this.#redis.multi();
      for (const key of keys) pipeline.pttl(`lo:${bucket}:lock:${this.#digest(bucket, key)}`);
      const results = (await pipeline.exec()) ?? [];
      const ms = Math.max(0, ...results.map(([, value]) => Number(value)));
      return ms > 0 ? Math.ceil(ms / 1000) : 0;
    } catch (err) {
      this.#onError(err);
      return 0;
    }
  }

  async recordFailure(bucket: string, keys: readonly string[]): Promise<void> {
    const { maxFailures, lockSeconds } = this.#policy;
    try {
      for (const key of keys) {
        const digest = this.#digest(bucket, key);
        const countKey = `lo:${bucket}:count:${digest}`;
        const results = await this.#redis
          .multi()
          .incr(countKey)
          .expire(countKey, lockSeconds, 'NX')
          .exec();
        const count = Number(results?.[0]?.[1] ?? 0);
        if (count >= maxFailures) {
          await this.#redis
            .multi()
            .set(`lo:${bucket}:lock:${digest}`, '1', 'EX', lockSeconds)
            .del(countKey)
            .exec();
        }
      }
    } catch (err) {
      this.#onError(err);
    }
  }
}
