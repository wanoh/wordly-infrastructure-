import { walletProofAbi } from '@wordplay/contracts';
import { decodeEventLog, type Hex } from 'viem';

/** What the backend needs from a transaction receipt (any chain reader can supply it). */
export interface ProofReceipt {
  status: 'success' | 'reverted';
  to: Hex | null;
  blockNumber: bigint;
  /** `logIndex` is the log's position in its block (payment verification needs it). */
  logs: readonly { address: Hex; topics: readonly Hex[]; data: Hex; logIndex?: number }[];
}

export type ProofCheck =
  | { kind: 'confirmed' }
  | { kind: 'pending' }
  | { kind: 'failed'; reason: 'tx_failed' | 'proof_mismatch' };

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

/**
 * Backend PRD §6.2: the receipt must be `success`, sent to `WALLET_PROOF_ADDRESS`, and carry
 * a `Proved(account, challenge)` log emitted by that contract with the challenge's address
 * and bytes; then it must be `confirmations` blocks deep. Pure; the caller supplies chain
 * data and handles replay (one tx per challenge, one challenge per tx).
 */
export function checkProof(input: {
  receipt: ProofReceipt | null;
  head: bigint;
  contract: Hex;
  account: Hex;
  challenge: Hex;
  confirmations: number;
}): ProofCheck {
  const { receipt } = input;
  if (receipt === null) return { kind: 'pending' };
  if (receipt.status !== 'success') return { kind: 'failed', reason: 'tx_failed' };
  if (!same(receipt.to, input.contract)) return { kind: 'failed', reason: 'proof_mismatch' };

  const proved = receipt.logs.some((log) => {
    if (!same(log.address, input.contract)) return false;
    try {
      const event = decodeEventLog({
        abi: walletProofAbi,
        eventName: 'Proved',
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
        strict: true,
      });
      return (
        same(event.args.account, input.account) &&
        event.args.challenge.toLowerCase() === input.challenge.toLowerCase()
      );
    } catch {
      return false;
    }
  });
  if (!proved) return { kind: 'failed', reason: 'proof_mismatch' };

  const depth = input.head - receipt.blockNumber + 1n;
  return depth >= BigInt(input.confirmations) ? { kind: 'confirmed' } : { kind: 'pending' };
}
