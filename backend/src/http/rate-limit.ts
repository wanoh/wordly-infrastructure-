import { createHmac } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Request, RequestHandler } from 'express';
import { AppError } from './errors.ts';

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the current window resets (for `Retry-After`). */
  retryAfterSeconds: number;
}

export interface RateLimiter {
  hit(bucket: string, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/**
 * Fixed-window counter in Redis, shared by every API node (Backend PRD §14). Keys are
 * HMAC'd so raw IPs and addresses never sit in Redis (CLAUDE.md rule 11). Fails open
 * (allows) when Redis is unavailable: auth must not go down with the cache.
 */
export class RedisRateLimiter implements RateLimiter {
  readonly #redis: Redis;
  readonly #secret: string;
  readonly #onError: (err: unknown) => void;

  constructor(redis: Redis, secret: string, onError: (err: unknown) => void = () => undefined) {
    this.#redis = redis;
    this.#secret = secret;
    this.#onError = onError;
  }

  async hit(
    bucket: string,
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const windowMs = windowSeconds * 1000;
    const now = Date.now();
    const window = Math.floor(now / windowMs);
    const digest = createHmac('sha256', this.#secret)
      .update(`rl:${bucket}:${key}`)
      .digest('base64url');
    const redisKey = `rl:${bucket}:${window}:${digest}`;
    try {
      const results = await this.#redis.multi().incr(redisKey).pexpire(redisKey, windowMs).exec();
      const count = Number(results?.[0]?.[1] ?? 0);
      return {
        allowed: count <= limit,
        retryAfterSeconds: Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 1000)),
      };
    } catch (err) {
      this.#onError(err);
      return { allowed: true, retryAfterSeconds: 0 };
    }
  }
}

export interface RateLimitRule {
  bucket: string;
  limit: number;
  windowSeconds: number;
  /** Key for this request, or undefined to skip the rule (e.g. no address in the body). */
  key: (req: Request) => string | undefined;
}

/** Applies every rule in order; the first exceeded rule answers 429 `RATE_LIMITED`. */
export function rateLimit(limiter: RateLimiter, rules: readonly RateLimitRule[]): RequestHandler {
  return async (req, res, next) => {
    for (const rule of rules) {
      const key = rule.key(req);
      if (key === undefined) continue;
      const result = await limiter.hit(rule.bucket, key, rule.limit, rule.windowSeconds);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        next(new AppError('RATE_LIMITED', 'Too many attempts, try again shortly'));
        return;
      }
    }
    next();
  };
}

/** Client IP as resolved by Express `trust proxy` (see TRUST_PROXY). */
export const byIp = (req: Request): string | undefined => req.ip ?? req.socket.remoteAddress;

/** Lowercased `address` from an already-parsed JSON body, if it looks like one. */
export const byBodyAddress = (req: Request): string | undefined => {
  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null || !('address' in body)) return undefined;
  const { address } = body;
  return typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address)
    ? address.toLowerCase()
    : undefined;
};
