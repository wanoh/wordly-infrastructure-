import { ApiError, NetworkError } from '@wordplay/api-client';
import { describe, expect, it } from 'vitest';
import { toApiFailure } from '../src/wallet/api-errors';
import { detectEnvironment } from '../src/wallet/detect';
import { toWalletFailure } from '../src/wallet/errors';

describe('detectEnvironment (MINI-001)', () => {
  it('distinguishes MiniPay, other wallets and none, without crashing', () => {
    expect(detectEnvironment({ ethereum: { isMiniPay: true } })).toBe('minipay');
    expect(detectEnvironment({ ethereum: {} })).toBe('injected-other');
    expect(detectEnvironment({ ethereum: { isMiniPay: 'yes' as unknown as boolean } })).toBe(
      'injected-other',
    );
    expect(detectEnvironment({})).toBe('none');
    expect(detectEnvironment({ ethereum: undefined })).toBe('none');
  });
});

describe('toWalletFailure (by code and name, never message)', () => {
  it.each([
    [{ name: 'UserRejectedRequestError' }, 'rejected'],
    [{ code: 4001 }, 'rejected'],
    [{ code: -32604 }, 'rejected'],
    [
      {
        name: 'ContractFunctionExecutionError',
        cause: { name: 'TransactionExecutionError', cause: { code: 4001 } },
      },
      'rejected',
    ],
    [{ name: 'ProviderNotFoundError' }, 'unavailable'],
    [{ name: 'Error', message: 'User rejected the request' }, 'failed'],
    [new Error('boom'), 'failed'],
    ['string', 'failed'],
  ])('%o → %s', (err, kind) => {
    expect(toWalletFailure(err).kind).toBe(kind);
  });
});

describe('toApiFailure', () => {
  const api = (
    code: ConstructorParameters<typeof ApiError>[0]['code'],
    extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {},
  ) => new ApiError({ code, status: 400, message: 'x', envelope: true, ...extra });

  it.each([
    [api('PROOF_REQUIRED'), 'proof_required'],
    [api('VALIDATION_FAILED', { details: { expectedChainId: 42220 } }), 'wrong_chain'],
    [api('VALIDATION_FAILED'), 'unknown'],
    [api('FORBIDDEN'), 'inactive'],
    [api('MAINTENANCE'), 'maintenance'],
    [api('CHAIN_UNAVAILABLE'), 'chain_unavailable'],
    [api('CONFLICT'), 'conflict'],
    [api('TX_ALREADY_USED'), 'conflict'],
    [api('NOT_FOUND'), 'unknown'],
    [new NetworkError('down', { cause: null, timedOut: false, aborted: false }), 'unreachable'],
    [new Error('x'), 'unknown'],
  ])('%s → %s', (err, kind) => {
    expect(toApiFailure(err).kind).toBe(kind);
  });

  it('keeps Retry-After for rate limits', () => {
    const failure = toApiFailure(api('RATE_LIMITED', { retryAfterSeconds: 12 }));
    expect(failure).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 12 });
  });
});
