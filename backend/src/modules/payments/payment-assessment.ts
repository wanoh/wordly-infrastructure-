import { decodeEventLog, erc20Abi, type Hex } from 'viem';
import type { ProofReceipt } from '../identity/wallet-proof.ts';

/** What an order expects of its transfer (snapshotted at quote time). */
export interface ExpectedPayment {
  token: `0x${string}`;
  payer: `0x${string}`;
  treasury: `0x${string}`;
  amountUnits: bigint;
  expiresAt: Date;
}

export interface AssessmentRules {
  confirmations: number;
  /** A transfer mined after `expiresAt + lateGraceMs` is late. */
  lateGraceMs: number;
}

export interface MatchedTransfer {
  logIndex: number;
  value: bigint;
}

/**
 * Outcome of checking one receipt against one order (Backend PRD §10). Never partial
 * credit: anything but an exact-or-over payment from the payer to the treasury, in time,
 * is either `failed` (no money reached the treasury) or `review` (money did, a human
 * decides).
 */
export type PaymentAssessment =
  | { kind: 'not_found' }
  | { kind: 'confirming'; confirmations: number }
  | { kind: 'failed'; reason: 'reverted' | 'no_transfer' }
  | {
      kind: 'review';
      reason: 'payer_mismatch' | 'underpaid' | 'late';
      /** The transfer the order would have used (absent for `payer_mismatch`). */
      transfer?: MatchedTransfer;
    }
  | { kind: 'paid'; transfer: MatchedTransfer; surplus: bigint };

interface DecodedTransfer {
  logIndex: number;
  from: string;
  to: string;
  value: bigint;
}

const lower = (value: string) => value.toLowerCase();

/** `Transfer` logs emitted by `token` in the receipt (other logs ignored). */
export function transfersOf(receipt: ProofReceipt, token: string): DecodedTransfer[] {
  const out: DecodedTransfer[] = [];
  for (const log of receipt.logs) {
    if (lower(log.address) !== lower(token) || log.logIndex === undefined) continue;
    try {
      const decoded = decodeEventLog({
        abi: erc20Abi,
        eventName: 'Transfer',
        topics: log.topics as [Hex, ...Hex[]],
        data: log.data,
      });
      out.push({
        logIndex: log.logIndex,
        from: lower(decoded.args.from),
        to: lower(decoded.args.to),
        value: decoded.args.value,
      });
    } catch {
      // Not a Transfer (e.g. Approval): skip.
    }
  }
  return out;
}

/**
 * Pure decision for a receipt. `head` is the latest block; `blockTime` the receipt block's
 * timestamp. Confirmations come first, so no decision is taken on a block that may reorg.
 */
export function assessPayment(
  expected: ExpectedPayment,
  receipt: ProofReceipt | null,
  chain: { head: bigint; blockTime: Date | null },
  rules: AssessmentRules,
): PaymentAssessment {
  if (receipt === null) return { kind: 'not_found' };
  const confirmations = Number(chain.head - receipt.blockNumber + 1n);
  if (confirmations < rules.confirmations) return { kind: 'confirming', confirmations };
  if (receipt.status !== 'success') return { kind: 'failed', reason: 'reverted' };

  const toTreasury = transfersOf(receipt, expected.token).filter(
    (t) => t.to === lower(expected.treasury),
  );
  if (toTreasury.length === 0) return { kind: 'failed', reason: 'no_transfer' };
  const fromPayer = toTreasury.filter((t) => t.from === lower(expected.payer));
  if (fromPayer.length === 0) return { kind: 'review', reason: 'payer_mismatch' };

  // One transfer must cover the amount; several smaller ones are not summed.
  const enough = fromPayer.find((t) => t.value >= expected.amountUnits);
  const best = enough ?? fromPayer.reduce((a, b) => (b.value > a.value ? b : a));
  const transfer = { logIndex: best.logIndex, value: best.value };
  if (enough === undefined) return { kind: 'review', reason: 'underpaid', transfer };

  if (
    chain.blockTime !== null &&
    chain.blockTime.getTime() > expected.expiresAt.getTime() + rules.lateGraceMs
  ) {
    return { kind: 'review', reason: 'late', transfer };
  }
  return { kind: 'paid', transfer, surplus: best.value - expected.amountUnits };
}
