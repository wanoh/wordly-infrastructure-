import { ErrorEnvelope, type ErrorCode } from '@wordplay/schemas';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

/** HTTP status per API error code. Exhaustive: adding a code without a status fails typecheck. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  IDEMPOTENCY_CONFLICT: 409,
  PROOF_REQUIRED: 409,
  WALLET_CONFLICT: 409,
  ENTITLEMENT_REQUIRED: 403,
  LIMIT_REACHED: 403,
  NOT_IN_WORD_LIST: 422,
  INVALID_GUESS_LENGTH: 422,
  SESSION_FINISHED: 409,
  DAILY_ALREADY_PLAYED: 409,
  ROOM_FULL: 409,
  ROOM_CLOSED: 409,
  INSUFFICIENT_GEMS: 409,
  ITEM_NOT_OWNED: 403,
  ORDER_EXPIRED: 410,
  PAYMENT_MISMATCH: 409,
  PAYMENT_PENDING: 409,
  TX_ALREADY_USED: 409,
  CHAIN_UNAVAILABLE: 503,
  MAINTENANCE: 503,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  override readonly name = 'AppError';
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options: { status?: number; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.code = code;
    this.status = options.status ?? ERROR_STATUS[code];
    this.details = options.details;
  }
}

/** Body-parser errors carry `type` and `status`. */
function isBodyParserError(err: unknown): err is { type: string; status: number } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    typeof err.type === 'string' &&
    err.type.startsWith('entity.')
  );
}

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) {
    // Paths and messages only: never echo submitted values back or into logs.
    return new AppError('VALIDATION_FAILED', 'Request validation failed', {
      details: {
        issues: err.issues.map((issue) => ({
          path: issue.path.map(String),
          message: issue.message,
        })),
      },
    });
  }
  if (isBodyParserError(err)) {
    return err.type === 'entity.too.large'
      ? new AppError('VALIDATION_FAILED', 'Request body too large', { status: 413 })
      : new AppError('VALIDATION_FAILED', 'Malformed request body', { status: 400 });
  }
  return new AppError('INTERNAL_ERROR', 'Internal server error');
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND', 'Route not found'));
};

/** Renders every error as the Backend PRD §5 envelope. */
export function errorHandler(options: { validateResponses: boolean }): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const appError = toAppError(err);
    if (appError.status >= 500) {
      req.log.error({ err }, 'unhandled error');
    } else {
      req.log.debug({ code: appError.code }, 'request rejected');
    }
    const body = {
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details !== undefined && { details: appError.details }),
        requestId: req.id,
      },
    };
    res.status(appError.status).json(options.validateResponses ? ErrorEnvelope.parse(body) : body);
  };
}
