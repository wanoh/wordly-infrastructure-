import { ErrorEnvelope, HealthReadyResponse } from '@wordplay/schemas';
import express from 'express';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.ts';
import { AppError, ERROR_STATUS, errorHandler, notFoundHandler } from '../src/http/errors.ts';
import { requestContext } from '../src/http/request-context.ts';
import type { SessionAuthenticator } from '../src/modules/identity/session.service.ts';

const logger = pino({ level: 'silent' });
const errorOf = (res: { body: unknown }) => ErrorEnvelope.parse(res.body).error;
const issuesOf = (res: { body: unknown }) =>
  z.object({ issues: z.array(z.object({ path: z.array(z.string()) })) }).parse(errorOf(res).details)
    .issues;
const ok = () => Promise.resolve();
const config = {
  DEPLOY_ENV: 'local' as const,
  APP_VERSION: 'abc1234',
  ALLOWED_ORIGINS: ['http://localhost:3000'],
  COOKIE_DOMAIN: 'localhost',
  TRUST_PROXY: 0,
};
/** No session is ever valid: session behaviour is covered against Postgres (integration). */
const noSessions: SessionAuthenticator = {
  authenticate: () => Promise.resolve(null),
  revoke: () => Promise.resolve(),
  csrfTokenFor: () => 'unused',
};
type DeployEnv = 'local' | 'staging' | 'production';
const app = (readiness = { database: ok, redis: ok }, deployEnv: DeployEnv = 'local') =>
  createApp({
    config: { ...config, DEPLOY_ENV: deployEnv },
    logger,
    readiness,
    sessions: noSessions,
  });

describe('health', () => {
  it('live → 200, not cacheable', async () => {
    const res = await request(app()).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', version: 'abc1234' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('ready → 200 when every check passes', async () => {
    const res = await request(app()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(HealthReadyResponse.parse(res.body)).toEqual({
      status: 'ok',
      checks: { database: 'ok', redis: 'ok' },
    });
  });

  it('ready → 503 when a check fails', async () => {
    const res = await request(
      app({ database: ok, redis: () => Promise.reject(new Error('down')) }),
    ).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable', checks: { database: 'ok', redis: 'fail' } });
  });

  it('ready → 503 when a check hangs past the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = request(
        app({ database: () => new Promise<never>(() => undefined), redis: ok }),
      )
        .get('/health/ready')
        .then((r) => r);
      await vi.waitFor(() => {
        expect(vi.getTimerCount()).toBeGreaterThan(0);
      });
      await vi.advanceTimersByTimeAsync(2000);
      const res = await pending;
      expect(res.status).toBe(503);
      expect(HealthReadyResponse.parse(res.body).checks).toEqual({ database: 'fail', redis: 'ok' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('request id', () => {
  it('echoes a well-formed inbound id', async () => {
    const res = await request(app()).get('/health/live').set('X-Request-Id', 'abc-123_DEF.9');
    expect(res.headers['x-request-id']).toBe('abc-123_DEF.9');
  });

  it.each(['short', 'x'.repeat(65), 'bad id with spaces', '<script>'])(
    'replaces malformed inbound id %j',
    async (inbound) => {
      const res = await request(app()).get('/health/live').set('X-Request-Id', inbound);
      expect(res.headers['x-request-id']).not.toBe(inbound);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});

describe('security headers & CORS', () => {
  it('sets helmet headers and hides the framework', async () => {
    const res = await request(app()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('allows configured origins with credentials', async () => {
    const res = await request(app())
      .options('/health/live')
      .set('Origin', 'http://localhost:3000')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-headers']).toContain('Idempotency-Key');
  });

  it('does not allow other origins', async () => {
    const res = await request(app()).get('/health/live').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('error envelope', () => {
  it('unknown route → 404 NOT_FOUND envelope with request id', async () => {
    const res = await request(app()).get('/v1/nope').set('X-Request-Id', 'req-12345678');
    expect(res.status).toBe(404);
    expect(ErrorEnvelope.parse(res.body)).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route not found', requestId: 'req-12345678' },
    });
  });

  // A minimal app with a few throwing routes, wired like the real one.
  const probeApp = (validateResponses = true) => {
    const a = express();
    a.use(requestContext(logger));
    a.use(express.json({ limit: '1kb' }));
    a.post('/echo', (req, res) => {
      res.json(z.object({ guess: z.string().length(5) }).parse(req.body));
    });
    a.get('/conflict', () => {
      throw new AppError('ROOM_FULL', 'Room is full', { details: { capacity: 2 } });
    });
    a.get('/boom', () => {
      throw new Error('secret internal detail');
    });
    a.use(notFoundHandler);
    a.use(errorHandler({ validateResponses }));
    return a;
  };

  it('AppError → mapped status and details', async () => {
    const res = await request(probeApp()).get('/conflict');
    expect(res.status).toBe(409);
    expect(errorOf(res)).toMatchObject({ code: 'ROOM_FULL', details: { capacity: 2 } });
  });

  it('ZodError → 400 VALIDATION_FAILED without echoing the input', async () => {
    const res = await request(probeApp()).post('/echo').send({ guess: 'TOOLONGSECRET' });
    expect(res.status).toBe(400);
    expect(errorOf(res).code).toBe('VALIDATION_FAILED');
    expect(issuesOf(res)[0]?.path).toEqual(['guess']);
    expect(JSON.stringify(res.body)).not.toContain('TOOLONGSECRET');
  });

  it('malformed JSON → 400, oversized body → 413', async () => {
    const bad = await request(probeApp())
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{"guess":');
    expect(bad.status).toBe(400);
    expect(errorOf(bad).code).toBe('VALIDATION_FAILED');

    const big = await request(probeApp())
      .post('/echo')
      .send({ guess: 'x'.repeat(2048) });
    expect(big.status).toBe(413);
  });

  it('unexpected error → 500 INTERNAL_ERROR without leaking the message', async () => {
    const res = await request(probeApp(false)).get('/boom');
    expect(res.status).toBe(500);
    expect(errorOf(res).code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('secret internal detail');
  });

  it('every error code has an HTTP status', () => {
    for (const status of Object.values(ERROR_STATUS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
  });
});

describe('openapi', () => {
  it('served outside production', async () => {
    const res = await request(app()).get('/v1/openapi.json');
    expect(res.status).toBe(200);
    const doc = z
      .object({ openapi: z.string(), paths: z.record(z.string(), z.unknown()) })
      .parse(res.body);
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toEqual([
      '/health/live',
      '/health/ready',
      '/v1/auth/session',
      '/v1/auth/logout',
      '/v1/auth/minipay/session',
      '/v1/auth/minipay/proof/challenge',
      '/v1/auth/minipay/proof/complete',
      '/v1/auth/minipay/proof/{challengeId}',
      '/v1/profile/options',
      '/v1/profile',
      '/v1/players/{handle}',
      '/v1/me/consents',
      '/v1/me/consents/{kind}',
      '/v1/reports',
      '/v1/games',
      '/v1/challenges/today',
      '/v1/me/entitlements',
      '/v1/sessions',
      '/v1/sessions/active',
      '/v1/sessions/{id}',
      '/v1/sessions/{id}/guesses',
      '/v1/sessions/recent',
      '/v1/stats/me',
      '/v1/rooms',
      '/v1/rooms/current',
      '/v1/rooms/join',
      '/v1/rooms/{id}',
      '/v1/rooms/{id}/leave',
      '/v1/rooms/{id}/close',
      '/v1/matches/history',
      '/v1/matches/{id}',
      '/v1/economy/balance',
      '/v1/shop/cosmetics',
      '/v1/shop/cosmetics/{itemId}/buy',
      '/v1/inventory',
      '/v1/inventory/equipped',
      '/v1/achievements',
      '/v1/me/achievements',
      '/v1/me/consents/onchain',
      '/v1/payments/options',
      '/v1/shop/gem-products',
      '/v1/purchases',
      '/v1/purchases/{orderId}/submit',
      '/v1/purchases/{orderId}',
      '/v1/subscriptions/plans',
      '/v1/subscriptions/me',
      '/v1/subscriptions/checkout',
      '/v1/subscriptions/me/cancel',
      '/v1/subscriptions/me/refund-request',
    ]);
  });

  it('served on staging', async () => {
    const res = await request(app(undefined, 'staging')).get('/v1/openapi.json');
    expect(res.status).toBe(200);
  });

  it('not served in production', async () => {
    const res = await request(app(undefined, 'production')).get('/v1/openapi.json');
    expect(res.status).toBe(404);
  });
});

describe('origin check and auth gate', () => {
  it('refuses state-changing /v1 requests without an Origin header', async () => {
    const res = await request(app()).post('/v1/anything').send({});
    expect(res.status).toBe(403);
    expect(errorOf(res).code).toBe('FORBIDDEN');
  });

  it('refuses state-changing /v1 requests from other origins', async () => {
    const res = await request(app()).post('/v1/anything').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
  });

  it('lets allowed origins through to routing', async () => {
    const res = await request(app()).post('/v1/anything').set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(404);
  });

  it('does not require an Origin on safe methods', async () => {
    const res = await request(app()).get('/v1/anything');
    expect(res.status).toBe(404);
  });

  it('GET /v1/auth/session without a session → 401 UNAUTHENTICATED', async () => {
    const res = await request(app()).get('/v1/auth/session');
    expect(res.status).toBe(401);
    expect(errorOf(res).code).toBe('UNAUTHENTICATED');
  });

  it('an invalid session cookie is cleared', async () => {
    const res = await request(app()).get('/v1/auth/session').set('Cookie', 'wp_session=garbage');
    expect(res.status).toBe(401);
    const cleared = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cleared.some((c) => c.startsWith('wp_session=;'))).toBe(true);
    expect(cleared.some((c) => c.startsWith('wp_csrf=;'))).toBe(true);
  });

  it('POST /v1/auth/logout without a session → 401', async () => {
    const res = await request(app()).post('/v1/auth/logout').set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(401);
  });
});
