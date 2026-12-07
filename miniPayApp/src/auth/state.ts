import type { PlayerSummary } from '@wordplay/schemas';

/**
 * MiniPay auth state machine (MiniPay PRD §3.1):
 *
 *   idle → detecting → unsupported
 *                    → connecting → connected → authenticating → authenticated
 *   authenticating → proof_required → proof_sending → proof_confirming → authenticated
 *                  → error (retry)
 *   connected + wrong chain → network_mismatch
 *   authenticated → signed_out (settings) → detecting (the player chose to sign in again)
 *
 * This module holds types only (it ships in every page's bundle; wallet code does not).
 */

export interface Account {
  address: `0x${string}`;
  chainId: number;
}

export type ProofFailure =
  | 'rejected'
  | 'wallet_error'
  | 'expired'
  | 'tx_failed'
  | 'proof_mismatch'
  | 'timeout'
  | 'unavailable';

export type AuthErrorKind =
  | 'wallet_unavailable'
  | 'connect_rejected'
  | 'backend_unreachable'
  | 'maintenance'
  | 'rate_limited'
  | 'account_inactive'
  | 'unknown';

export type AuthState =
  | { status: 'idle' }
  | { status: 'detecting' }
  | { status: 'unsupported'; reason: 'no_wallet' | 'other_wallet' }
  | { status: 'connecting' }
  | ({ status: 'connected' } & Account)
  | ({ status: 'network_mismatch'; expectedChainId: number } & Account)
  | ({ status: 'authenticating' } & Account)
  | ({ status: 'authenticated'; player: PlayerSummary; isNewPlayer: boolean } & Account)
  | ({ status: 'proof_required'; failure?: ProofFailure } & Account)
  | ({ status: 'proof_sending' } & Account)
  | ({ status: 'proof_confirming'; txHash: `0x${string}` } & Account)
  | { status: 'error'; kind: AuthErrorKind; retryAfterSeconds?: number }
  | { status: 'signed_out' };

export type AuthStatus = AuthState['status'];

/** States shown as "working on it" (no action for the player). */
export const BUSY_STATUSES: ReadonlySet<AuthStatus> = new Set([
  'idle',
  'detecting',
  'connecting',
  'connected',
  'authenticating',
]);
