import { WalletFailure } from '../auth/flow';

/** EIP-1193 user rejection (4001) and MiniPay's permission-denied code (MiniPay PRD §1.11). */
const REJECTION_CODES = new Set([4001, -32604]);
const UNAVAILABLE_NAMES = new Set([
  'ProviderNotFoundError',
  'ConnectorNotFoundError',
  'ConnectorUnavailableReconnectingError',
]);

/**
 * Maps wallet/wagmi/viem errors to a WalletFailure by error **codes and names**, walking
 * the `cause` chain (viem wraps provider errors). Never by message text (PRD §1.11).
 */
export function toWalletFailure(err: unknown): WalletFailure {
  let current: unknown = err;
  for (let depth = 0; depth < 8 && current !== null && typeof current === 'object'; depth++) {
    const e = current as { name?: unknown; code?: unknown; cause?: unknown };
    if (
      e.name === 'UserRejectedRequestError' ||
      (typeof e.code === 'number' && REJECTION_CODES.has(e.code))
    ) {
      return new WalletFailure('rejected');
    }
    if (typeof e.name === 'string' && UNAVAILABLE_NAMES.has(e.name))
      return new WalletFailure('unavailable');
    current = e.cause;
  }
  return new WalletFailure('failed');
}
