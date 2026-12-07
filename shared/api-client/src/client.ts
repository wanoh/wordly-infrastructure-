import { CSRF_HEADER, ErrorEnvelope, IDEMPOTENCY_HEADER } from '@wordplay/schemas';
import type { z } from 'zod';
import { ENDPOINTS, type Endpoint, type EndpointName, type Endpoints } from './endpoints.js';
import {
  ApiError,
  codeForStatus,
  NetworkError,
  RequestValidationError,
  ResponseValidationError,
} from './errors.js';
import { newIdempotencyKey } from './idempotency.js';

export interface ApiClientOptions {
  /** API origin, e.g. `https://api.example.com` (config, never hardcoded in apps). */
  baseUrl: string;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Validate every 2xx body against its schema (default true). */
  validateResponses?: boolean;
  /** Per attempt (default 15 000 ms). */
  timeoutMs?: number;
  /** Extra attempts after a network failure, for retry-safe endpoints only (default 1). */
  networkRetries?: number;
  /** Called on any 401, e.g. to route to sign-in. */
  onUnauthenticated?: (error: ApiError) => void;
  /** Test seam; defaults to `crypto.randomUUID()`. */
  idempotencyKey?: () => string;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

type FieldOf<E, K extends 'params' | 'query' | 'body'> =
  E extends Readonly<Record<K, infer S extends z.ZodType>> ? Record<K, z.input<S>> : unknown;

/**
 * Input for one endpoint: path params, query and body as their schemas' input types. Pass
 * `idempotencyKey` to reuse a key across your own retries of the same user action.
 */
export type InputOf<E> = FieldOf<E, 'params'> &
  FieldOf<E, 'query'> &
  FieldOf<E, 'body'> &
  (E extends { readonly idempotent: true } ? { idempotencyKey?: string } : unknown) &
  RequestOptions;

export type OutputOf<E> = E extends { readonly response: infer R extends z.ZodType }
  ? z.output<R>
  : undefined;

type Args<E> = object extends InputOf<E> ? [input?: InputOf<E>] : [input: InputOf<E>];

export type EndpointMethods = {
  [K in EndpointName]: (...args: Args<Endpoints[K]>) => Promise<OutputOf<Endpoints[K]>>;
};

export type ApiClient = EndpointMethods & {
  /** The CSRF token for the current session, if known. */
  readonly csrfToken: string | undefined;
  /** Forget the CSRF token (e.g. after an account switch). */
  clearCsrfToken(): void;
};

interface RawInput {
  params?: unknown;
  query?: unknown;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

const SAFE_METHODS = new Set(['GET']);

/**
 * Typed fetch client (Shared PRD §1): cookie credentials, CSRF header on cookie-authenticated
 * writes, Idempotency-Key on creating POSTs, runtime response validation, error mapping.
 * The client never decides outcomes; it only carries what the server says (CLAUDE.md rule 1).
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/u, '');
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const validate = options.validateResponses ?? true;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const networkRetries = options.networkRetries ?? 1;
  const makeKey = options.idempotencyKey ?? newIdempotencyKey;

  let csrfToken: string | undefined;
  let csrfLoading: Promise<string> | undefined;

  async function ensureCsrf(): Promise<string> {
    if (csrfToken !== undefined) return csrfToken;
    // Single flight: concurrent writes share one `GET /v1/auth/session`.
    csrfLoading ??= call('getAuthSession', {}).then(
      (session) => {
        csrfLoading = undefined;
        return session.csrfToken;
      },
      (err: unknown) => {
        csrfLoading = undefined;
        throw err;
      },
    );
    return csrfLoading;
  }

  async function call<K extends EndpointName>(
    name: K,
    rawInput: RawInput,
  ): Promise<OutputOf<Endpoints[K]>> {
    const ep: Endpoint = ENDPOINTS[name];
    const parse = (schema: z.ZodType | undefined, value: unknown): unknown => {
      if (schema === undefined) return undefined;
      const result = schema.safeParse(value);
      if (!result.success) throw new RequestValidationError(name, result.error);
      return result.data;
    };
    const params = parse(ep.params, rawInput.params ?? {}) as Record<string, string> | undefined;
    const query = parse(ep.query, rawInput.query ?? {}) as
      Record<string, string | undefined> | undefined;
    const body = ep.body === undefined ? undefined : parse(ep.body, rawInput.body);

    let path: string = ep.path;
    for (const [key, value] of Object.entries(params ?? {})) {
      path = path.replace(`{${key}}`, encodeURIComponent(value));
    }
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) search.set(key, value);
    }
    const qs = search.size > 0 ? `?${search.toString()}` : '';
    const url = `${baseUrl}${path}${qs}`;

    const headers = new Headers({ Accept: 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (ep.auth && !SAFE_METHODS.has(ep.method)) headers.set(CSRF_HEADER, await ensureCsrf());
    if (ep.idempotent) headers.set(IDEMPOTENCY_HEADER, rawInput.idempotencyKey ?? makeKey());
    const init: RequestInit = {
      method: ep.method,
      headers,
      credentials: 'include',
      ...(body !== undefined && { body: JSON.stringify(body) }),
    };

    const attempts = ep.retrySafe ? 1 + networkRetries : 1;
    let response: Response | undefined;
    for (let attempt = 1; response === undefined; attempt++) {
      try {
        response = await fetchWithTimeout(doFetch, url, init, timeoutMs, rawInput.signal);
      } catch (err) {
        if (!(err instanceof NetworkError) || err.aborted || attempt >= attempts) throw err;
      }
    }

    if (!response.ok)
      throw await toApiError(response, options.onUnauthenticated, () => {
        csrfToken = undefined;
      });

    if (ep.response === null) {
      await response.body?.cancel();
      if (ep.endsSession) csrfToken = undefined;
      return undefined as OutputOf<Endpoints[K]>;
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch (err) {
      throw new ResponseValidationError(name, response.status, err);
    }
    let data: unknown = json;
    if (validate) {
      const result = ep.response.safeParse(json);
      if (!result.success) throw new ResponseValidationError(name, response.status, result.error);
      data = result.data;
    }
    if (ep.csrfFrom) csrfToken = (ep.csrfFrom as (r: unknown) => string)(data);
    if (ep.endsSession) csrfToken = undefined;
    return data as OutputOf<Endpoints[K]>;
  }

  const methods = Object.fromEntries(
    (Object.keys(ENDPOINTS) as EndpointName[]).map((name) => [
      name,
      (input: RawInput = {}) => call(name, input),
    ]),
  ) as EndpointMethods;

  // defineProperty keeps `csrfToken` live (Object.assign would copy its value once).
  return Object.defineProperties(methods, {
    csrfToken: { get: () => csrfToken, enumerable: true },
    clearCsrfToken: {
      value: () => {
        csrfToken = undefined;
      },
    },
  }) as ApiClient;
}

async function fetchWithTimeout(
  doFetch: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<Response> {
  if (signal?.aborted) {
    throw new NetworkError('Request aborted', {
      cause: signal.reason,
      timedOut: false,
      aborted: true,
    });
  }
  // Manual wiring instead of AbortSignal.any/timeout: older Android webviews lack them.
  const controller = new AbortController();
  // An object, not a `let`: the flag is set in a callback TS cannot see.
  const state = { timedOut: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => {
    controller.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await doFetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    const aborted = signal?.aborted ?? false;
    const { timedOut } = state;
    const message = timedOut ? 'Request timed out' : aborted ? 'Request aborted' : 'Network error';
    throw new NetworkError(message, { cause: err, timedOut, aborted });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function toApiError(
  response: Response,
  onUnauthenticated: ((error: ApiError) => void) | undefined,
  forgetCsrf: () => void,
): Promise<ApiError> {
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  const retryAfter = Number(response.headers.get('Retry-After'));
  const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
  const parsed = ErrorEnvelope.safeParse(json);
  const error = parsed.success
    ? new ApiError({
        code: parsed.data.error.code,
        status: response.status,
        message: parsed.data.error.message,
        details: parsed.data.error.details,
        requestId: parsed.data.error.requestId,
        retryAfterSeconds,
        envelope: true,
      })
    : new ApiError({
        code: codeForStatus(response.status),
        status: response.status,
        message: `HTTP ${String(response.status)}`,
        retryAfterSeconds,
        envelope: false,
      });
  if (response.status === 401) {
    forgetCsrf();
    onUnauthenticated?.(error);
  }
  return error;
}
