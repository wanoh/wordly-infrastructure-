import type {
  AuthSessionResponse,
  GameSessionView,
  GamesResponse,
  ProfileView,
  SessionView,
} from '@wordplay/schemas';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import {
  ApiError,
  createApiClient,
  ENDPOINTS,
  isApiError,
  NetworkError,
  RequestValidationError,
  ResponseValidationError,
  type ApiClient,
  type ApiClientOptions,
} from '../src/index.js';

const BASE = 'https://api.test';
const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const client = (over: Partial<ApiClientOptions> = {}): ApiClient =>
  createApiClient({ baseUrl: `${BASE}/`, ...over });

const SESSION_ID = '0190f4a2-5d1e-7c3b-8a9f-0123456789ab';
const KEY = '0190f4a2-5d1e-7c3b-8a9f-00000000beef';

const sessionView = (csrfToken: string): SessionView => ({
  channel: 'minipay',
  expiresAt: '2027-01-06T00:00:00.000Z',
  csrfToken,
});
const authResponse: AuthSessionResponse = {
  player: { handle: 'pabcdefghjk', nickname: null },
  session: sessionView('csrf-from-sign-in'),
  isNewPlayer: true,
};
const games: GamesResponse = {
  games: [
    {
      id: 'classic5',
      name: 'Classic',
      wordLength: 5,
      maxAttempts: 6,
      modes: ['daily', 'practice', 'match'],
      minTier: 'explorer',
      languages: ['en'],
    },
  ],
};
const gameSession: GameSessionView = {
  id: SESSION_ID,
  gameId: 'classic5',
  mode: 'daily',
  language: 'en',
  puzzleDate: '2026-12-07',
  wordLength: 5,
  maxAttempts: 6,
  status: 'active',
  guesses: [],
  attemptsLeft: 6,
  startedAt: '2026-12-07T10:00:00.000Z',
  expiresAt: '2026-12-08T00:00:00.000Z',
};
const profile: ProfileView = {
  handle: 'pabcdefghjk',
  nickname: 'Nia',
  bio: null,
  avatarItemId: null,
  countryCode: null,
  language: 'en',
  visibility: 'private',
  moderationStatus: 'ok',
  onboarded: false,
  updatedAt: '2026-12-07T10:00:00.000Z',
};
const envelope = (code: string, message: string, details?: object) => ({
  error: { code, message, ...(details && { details }), requestId: 'req-1' },
});

describe('typed endpoints', () => {
  it('GET with credentials included; body validated and typed', async () => {
    server.use(http.get(`${BASE}/v1/games`, () => HttpResponse.json(games)));
    // Node's fetch ignores `credentials`, so assert on what the client hands to fetch.
    let credentials: RequestCredentials | undefined;
    const spyFetch: typeof fetch = (input, init) => {
      credentials = init?.credentials;
      return fetch(input, init);
    };
    const result = await client({ fetch: spyFetch }).getGames();
    expectTypeOf(result).toEqualTypeOf<GamesResponse>();
    expect(result).toEqual(games);
    expect(credentials).toBe('include');
  });

  it('encodes path params and drops undefined query values', async () => {
    const seen: string[] = [];
    server.use(
      http.get(`${BASE}/v1/players/:handle`, ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({ handle: 'a b', nickname: null, visibility: 'private' });
      }),
      http.get(`${BASE}/v1/challenges/today`, ({ request }) => {
        seen.push(new URL(request.url).search);
        return HttpResponse.json({
          challengeId: SESSION_ID,
          puzzleDate: '2026-12-07',
          wordLength: 5,
          maxAttempts: 6,
          nextResetAt: '2026-12-08T00:00:00.000Z',
          played: false,
        });
      }),
    );
    const api = client();
    await api.getPlayer({ params: { handle: 'a b/../x' } }).catch(() => undefined);
    await api.getTodayChallenge({ query: { gameId: 'classic5' } });
    expect(seen).toEqual(['/v1/players/a%20b%2F..%2Fx', '?gameId=classic5']);
  });

  it('invalid input is refused before anything is sent', async () => {
    const api = client();
    const err: unknown = await api
      .getSession({ params: { id: 'not-a-uuid' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RequestValidationError);
    // onUnhandledFrame: 'error' would have failed the test had a request gone out.
  });

  it('every endpoint has a method on the client', () => {
    const api = client();
    for (const name of Object.keys(ENDPOINTS)) {
      expect(typeof (api as unknown as Record<string, unknown>)[name]).toBe('function');
    }
  });
});

describe('CSRF', () => {
  it('keeps the token from sign-in and sends it on cookie-authenticated writes', async () => {
    const csrfSeen: (string | null)[] = [];
    server.use(
      http.post(`${BASE}/v1/auth/minipay/session`, ({ request }) => {
        csrfSeen.push(request.headers.get('X-CSRF-Token'));
        return HttpResponse.json(authResponse);
      }),
      http.patch(`${BASE}/v1/profile`, ({ request }) => {
        csrfSeen.push(request.headers.get('X-CSRF-Token'));
        return HttpResponse.json(profile);
      }),
    );
    const api = client();
    await api.miniPaySession({
      body: { address: `0x${'Ab'.repeat(20)}`, chainId: 11142220 },
    });
    expect(api.csrfToken).toBe('csrf-from-sign-in');
    await api.updateProfile({ body: { nickname: 'Nia' } });
    // No CSRF on the unauthenticated sign-in call; the stored token on the write.
    expect(csrfSeen).toEqual([null, 'csrf-from-sign-in']);
  });

  it('fetches the token once (single flight) when a write needs it', async () => {
    let sessionCalls = 0;
    const csrfSeen: (string | null)[] = [];
    server.use(
      http.get(`${BASE}/v1/auth/session`, async () => {
        sessionCalls++;
        await delay(20);
        return HttpResponse.json(sessionView('lazy-token'));
      }),
      http.post(`${BASE}/v1/me/consents`, ({ request }) => {
        csrfSeen.push(request.headers.get('X-CSRF-Token'));
        return HttpResponse.json({ terms: null, privacy: null, analytics: null });
      }),
    );
    const api = client({ validateResponses: false });
    await Promise.all(
      Array.from({ length: 3 }, () =>
        api.grantConsent({ body: { kind: 'analytics', version: 'a1' } }),
      ),
    );
    expect(sessionCalls).toBe(1);
    expect(csrfSeen).toEqual(['lazy-token', 'lazy-token', 'lazy-token']);
  });

  it('a 401 while fetching the token surfaces as UNAUTHENTICATED and can be retried', async () => {
    server.use(
      http.get(`${BASE}/v1/auth/session`, () =>
        HttpResponse.json(envelope('UNAUTHENTICATED', 'Sign in'), { status: 401 }),
      ),
    );
    const api = client();
    const err: unknown = await api.logout().catch((e: unknown) => e);
    expect(isApiError(err, 'UNAUTHENTICATED')).toBe(true);
    server.use(
      http.get(`${BASE}/v1/auth/session`, () => HttpResponse.json(sessionView('second-try'))),
      http.post(`${BASE}/v1/auth/logout`, () => new HttpResponse(null, { status: 204 })),
    );
    await expect(api.logout()).resolves.toBeUndefined();
  });

  it('logout and any 401 forget the token', async () => {
    const unauthenticated: ApiError[] = [];
    server.use(
      http.get(`${BASE}/v1/auth/session`, () => HttpResponse.json(sessionView('t1'))),
      http.post(`${BASE}/v1/auth/logout`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${BASE}/v1/profile`, () =>
        HttpResponse.json(envelope('UNAUTHENTICATED', 'Sign in'), { status: 401 }),
      ),
    );
    const api = client({ onUnauthenticated: (e) => unauthenticated.push(e) });
    await api.getAuthSession();
    expect(api.csrfToken).toBe('t1');
    await api.logout();
    expect(api.csrfToken).toBeUndefined();

    await api.getAuthSession();
    await api.getProfile().catch(() => undefined);
    expect(api.csrfToken).toBeUndefined();
    expect(unauthenticated.map((e) => e.code)).toEqual(['UNAUTHENTICATED']);

    await api.getAuthSession();
    api.clearCsrfToken();
    expect(api.csrfToken).toBeUndefined();
  });
});

describe('Idempotency-Key', () => {
  const sessionHandlers = (keys: (string | null)[], failFirst = 0) => {
    let calls = 0;
    return [
      http.get(`${BASE}/v1/auth/session`, () => HttpResponse.json(sessionView('t'))),
      http.post(`${BASE}/v1/sessions`, ({ request }) => {
        keys.push(request.headers.get('Idempotency-Key'));
        calls++;
        if (calls <= failFirst) return HttpResponse.error();
        return HttpResponse.json(gameSession, { status: 201 });
      }),
    ];
  };

  it('sends a fresh UUID per call when none is given', async () => {
    const keys: (string | null)[] = [];
    server.use(...sessionHandlers(keys));
    const api = client();
    await api.createSession({ body: { gameId: 'classic5', mode: 'daily' } });
    await api.createSession({ body: { gameId: 'classic5', mode: 'daily' } });
    expect(keys).toHaveLength(2);
    for (const k of keys) expect(k).toMatch(/^[0-9a-f-]{36}$/u);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('uses the caller key, and the same key on the automatic network retry', async () => {
    const keys: (string | null)[] = [];
    server.use(...sessionHandlers(keys, 1));
    const result = await client().createSession({
      body: { gameId: 'classic5', mode: 'daily' },
      idempotencyKey: KEY,
    });
    expect(result.id).toBe(SESSION_ID);
    expect(keys).toEqual([KEY, KEY]);
  });

  it('gives up after the configured retries with a NetworkError', async () => {
    const keys: (string | null)[] = [];
    server.use(...sessionHandlers(keys, 5));
    const err: unknown = await client({ networkRetries: 2 })
      .createSession({ body: { gameId: 'classic5', mode: 'practice' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('never retries a write that is not retry-safe', async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/v1/auth/session`, () => HttpResponse.json(sessionView('t'))),
      http.patch(`${BASE}/v1/profile`, () => {
        calls++;
        return HttpResponse.error();
      }),
    );
    await expect(client().updateProfile({ body: { bio: 'hi' } })).rejects.toBeInstanceOf(
      NetworkError,
    );
    expect(calls).toBe(1);
  });
});

describe('error mapping', () => {
  it('maps the envelope to ApiError with code, details and request id', async () => {
    server.use(
      http.get(`${BASE}/v1/auth/session`, () => HttpResponse.json(sessionView('t'))),
      http.post(`${BASE}/v1/sessions`, () =>
        HttpResponse.json(
          envelope('LIMIT_REACHED', 'Daily limit reached', {
            feature: 'practice.daily_limit',
            limit: 10,
          }),
          { status: 403 },
        ),
      ),
    );
    const err: unknown = await client()
      .createSession({ body: { gameId: 'classic5', mode: 'practice' } })
      .catch((e: unknown) => e);
    expect(isApiError(err, 'LIMIT_REACHED')).toBe(true);
    expect(err).toMatchObject({
      status: 403,
      message: 'Daily limit reached',
      details: { feature: 'practice.daily_limit', limit: 10 },
      requestId: 'req-1',
      envelope: true,
    });
  });

  it('429 carries Retry-After', async () => {
    server.use(
      http.get(`${BASE}/v1/games`, () =>
        HttpResponse.json(envelope('RATE_LIMITED', 'Slow down'), {
          status: 429,
          headers: { 'Retry-After': '17' },
        }),
      ),
    );
    const err: unknown = await client()
      .getGames()
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 17 });
  });

  it('a gateway page without an envelope maps by status', async () => {
    server.use(
      http.get(`${BASE}/v1/games`, () =>
        HttpResponse.text('<html>Bad gateway</html>', { status: 502 }),
      ),
    );
    const err: unknown = await client()
      .getGames()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'MAINTENANCE', status: 502, envelope: false });
  });

  it.each([
    [400, 'VALIDATION_FAILED'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [413, 'VALIDATION_FAILED'],
    [503, 'MAINTENANCE'],
    [504, 'MAINTENANCE'],
    [409, 'CONFLICT'],
    [500, 'INTERNAL_ERROR'],
  ])('status %i without envelope → %s', async (status, code) => {
    server.use(http.get(`${BASE}/v1/games`, () => new HttpResponse(null, { status })));
    await expect(client().getGames()).rejects.toMatchObject({ code });
  });
});

describe('response validation', () => {
  it('a body that breaks the contract is a ResponseValidationError', async () => {
    server.use(http.get(`${BASE}/v1/games`, () => HttpResponse.json({ games: [{ id: 1 }] })));
    const err: unknown = await client()
      .getGames()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResponseValidationError);
    expect(err).toMatchObject({ endpoint: 'getGames', status: 200 });
  });

  it('non-JSON 2xx is a ResponseValidationError', async () => {
    server.use(http.get(`${BASE}/v1/games`, () => HttpResponse.text('ok')));
    await expect(client().getGames()).rejects.toBeInstanceOf(ResponseValidationError);
  });

  it('unknown extra fields are dropped (older cached clients keep working)', async () => {
    server.use(
      http.get(`${BASE}/v1/games`, () => HttpResponse.json({ ...games, futureField: true })),
    );
    expect(await client().getGames()).toEqual(games);
  });

  it('validation can be switched off', async () => {
    server.use(http.get(`${BASE}/v1/games`, () => HttpResponse.json({ anything: 1 })));
    expect(await client({ validateResponses: false }).getGames()).toEqual({ anything: 1 });
  });
});

describe('timeouts and aborts', () => {
  it('times out with NetworkError.timedOut (and retries once for safe endpoints)', async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/v1/games`, async () => {
        calls++;
        await delay(200);
        return HttpResponse.json(games);
      }),
    );
    const err: unknown = await client({ timeoutMs: 20 })
      .getGames()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err).toMatchObject({ timedOut: true, aborted: false });
    expect(calls).toBe(2);
  });

  it('a caller abort is not retried', async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/v1/games`, async () => {
        calls++;
        await delay(200);
        return HttpResponse.json(games);
      }),
    );
    const controller = new AbortController();
    const pending = client().getGames({ signal: controller.signal });
    setTimeout(() => {
      controller.abort();
    }, 10);
    await expect(pending).rejects.toMatchObject({ aborted: true, timedOut: false });
    expect(calls).toBe(1);

    const already = new AbortController();
    already.abort();
    await expect(client().getGames({ signal: already.signal })).rejects.toMatchObject({
      aborted: true,
    });
    expect(calls).toBe(1);
  });
});

describe('types', () => {
  it('required inputs are required; outputs follow the response schema', () => {
    const api = client();
    expectTypeOf(api.getSession).parameter(0).toHaveProperty('params');
    expectTypeOf(api.createSession).parameter(0).toHaveProperty('idempotencyKey');
    expectTypeOf(api.logout).returns.resolves.toBeUndefined();
    // @ts-expect-error a guess needs its session id
    void api.submitGuess({ body: { guess: 'crane', clientGuessId: KEY } }).catch(() => undefined);
  });
});
