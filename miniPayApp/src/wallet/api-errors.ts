import { ApiError, NetworkError } from '@wordplay/api-client';
import { ApiFailure } from '../auth/flow';

/** Maps api-client errors to the auth flow's ApiFailure (by error code, never by message). */
export function toApiFailure(err: unknown): ApiFailure {
  if (err instanceof NetworkError) return new ApiFailure('unreachable');
  if (!(err instanceof ApiError)) return new ApiFailure('unknown');
  switch (err.code) {
    case 'PROOF_REQUIRED':
      return new ApiFailure('proof_required');
    case 'VALIDATION_FAILED':
      // The session endpoint names the chain it expects when the wallet is on another one.
      return new ApiFailure(
        err.details?.['expectedChainId'] !== undefined ? 'wrong_chain' : 'unknown',
      );
    case 'FORBIDDEN':
      return new ApiFailure('inactive');
    case 'RATE_LIMITED':
      return new ApiFailure('rate_limited', err.retryAfterSeconds);
    case 'MAINTENANCE':
      return new ApiFailure('maintenance');
    case 'CHAIN_UNAVAILABLE':
      return new ApiFailure('chain_unavailable');
    case 'CONFLICT':
    case 'TX_ALREADY_USED':
      return new ApiFailure('conflict');
    default:
      return new ApiFailure('unknown');
  }
}

/** Runs an API call and rethrows its failure as an ApiFailure. */
export async function mapped<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw toApiFailure(err);
  }
}
