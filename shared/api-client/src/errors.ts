import type { ErrorCode } from '@wordplay/schemas';

/** Base class: every failure from the client is one of the subclasses below. */
export abstract class ApiClientError extends Error {}

/**
 * The server answered with an error. `code` comes from the error envelope; when a proxy or
 * CDN answered without one, it is derived from the HTTP status and `envelope` is false.
 */
export class ApiError extends ApiClientError {
  override readonly name = 'ApiError';
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;
  readonly requestId: string | undefined;
  /** From `Retry-After` on 429/503. */
  readonly retryAfterSeconds: number | undefined;
  readonly envelope: boolean;

  constructor(init: {
    code: ErrorCode;
    status: number;
    message: string;
    details?: Record<string, unknown> | undefined;
    requestId?: string | undefined;
    retryAfterSeconds?: number | undefined;
    envelope: boolean;
  }) {
    super(init.message);
    this.code = init.code;
    this.status = init.status;
    this.details = init.details;
    this.requestId = init.requestId;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.envelope = init.envelope;
  }
}

/** The request never got an HTTP response (offline, DNS, CORS, timeout, abort). */
export class NetworkError extends ApiClientError {
  override readonly name = 'NetworkError';
  readonly timedOut: boolean;
  readonly aborted: boolean;

  constructor(message: string, options: { cause: unknown; timedOut: boolean; aborted: boolean }) {
    super(message, { cause: options.cause });
    this.timedOut = options.timedOut;
    this.aborted = options.aborted;
  }
}

/** A 2xx body did not match its schema: client and server disagree on the contract. */
export class ResponseValidationError extends ApiClientError {
  override readonly name = 'ResponseValidationError';
  readonly endpoint: string;
  readonly status: number;

  constructor(endpoint: string, status: number, cause: unknown) {
    super(`Response from ${endpoint} did not match its schema`, { cause });
    this.endpoint = endpoint;
    this.status = status;
  }
}

/** The caller's input failed the request schema; nothing was sent. */
export class RequestValidationError extends ApiClientError {
  override readonly name = 'RequestValidationError';
  readonly endpoint: string;

  constructor(endpoint: string, cause: unknown) {
    super(`Invalid input for ${endpoint}`, { cause });
    this.endpoint = endpoint;
  }
}

/** `isApiError(err, 'LIMIT_REACHED')` narrows for UI branching on server codes. */
export function isApiError(err: unknown, code?: ErrorCode): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}

/** Codes for error responses that carry no envelope (proxy pages, gateway errors). */
export function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
    case 413:
      return 'VALIDATION_FAILED';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    case 502:
    case 503:
    case 504:
      return 'MAINTENANCE';
    default:
      return 'INTERNAL_ERROR';
  }
}
