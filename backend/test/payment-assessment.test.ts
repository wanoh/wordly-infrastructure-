import { readFileSync } from 'node:fs';
import { encodeAbiParameters, pad, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { paymentRetryDelayMs } from '../src/jobs/payment-verifications.ts';
import type { ProofReceipt } from '../src/modules/identity/wallet-proof.ts';
import {
  assessPayment,
  transfersOf,
  type ExpectedPayment,
} from '../src/modules/payments/payment-assessment.ts';

/**
 * A real ERC-20 transfer on Celo Sepolia, recorded from the public chain on 2026-12-25 (the
 * M0-4 spike recorded none), so the decoder is checked against a receipt as Celo returns it.
 */
interface Recorded {
  token: string;
  decimals: number;
  transactionHash: Hex;
  status: 'success' | 'reverted';
  to: Hex | null;
  blockNumber: string;
  blockTimestamp: number;
  logs: { address: Hex; topics: Hex[]; data: Hex; logIndex: number }[];
  transfer: { logIndex: number; from: string; to: string; value: string };
}
const fixture = JSON.parse(
  readFileSync(new URL('fixtures/celo-sepolia-receipts.json', import.meta.url), 'utf8'),
) as { chainId: number; receipts: Record<string, Recorded> };
const usdc = fixture.receipts['USDC'];
if (usdc === undefined) throw new Error('fixture has no USDC receipt');

const recorded: ProofReceipt = {
  status: usdc.status,
  to: usdc.to,
  blockNumber: BigInt(usdc.blockNumber),
  logs: usdc.logs,
};
const blockTime = new Date(usdc.blockTimestamp * 1000);
const expected: ExpectedPayment = {
  token: usdc.token as `0x${string}`,
  payer: usdc.transfer.from as `0x${string}`,
  treasury: usdc.transfer.to as `0x${string}`,
  amountUnits: BigInt(usdc.transfer.value),
  expiresAt: new Date(blockTime.getTime() + 60_000),
};
const rules = { confirmations: 3, lateGraceMs: 60_000 };
const settled = { head: recorded.blockNumber + 10n, blockTime };

const TOKEN = '0x1111111111111111111111111111111111111111';
const PAYER = '0x2222222222222222222222222222222222222222';
const TREASURY = '0x3333333333333333333333333333333333333333';
const OTHER = '0x4444444444444444444444444444444444444444';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const transferLog = (from: string, to: string, value: bigint, logIndex: number, token = TOKEN) => ({
  address: token as Hex,
  topics: [TRANSFER_TOPIC, pad(from as Hex), pad(to as Hex)] as Hex[],
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
  logIndex,
});
const receiptWith = (
  logs: ProofReceipt['logs'],
  status: ProofReceipt['status'] = 'success',
): ProofReceipt => ({ status, to: TOKEN, blockNumber: 100n, logs });
const synthetic: ExpectedPayment = {
  token: TOKEN,
  payer: PAYER,
  treasury: TREASURY,
  amountUnits: 990_000n,
  expiresAt: new Date('2026-12-25T12:15:00Z'),
};
const onTime = { head: 102n, blockTime: new Date('2026-12-25T12:10:00Z') };

describe('transfersOf (recorded Celo Sepolia receipt)', () => {
  it('decodes the USDC Transfer as recorded', () => {
    expect(fixture.chainId).toBe(11142220);
    expect(transfersOf(recorded, usdc.token)).toEqual([
      {
        logIndex: usdc.transfer.logIndex,
        from: usdc.transfer.from,
        to: usdc.transfer.to,
        value: BigInt(usdc.transfer.value),
      },
    ]);
  });

  it('ignores logs of other contracts and non-Transfer events', () => {
    expect(transfersOf(recorded, OTHER)).toEqual([]);
    const approval = {
      ...transferLog(PAYER, TREASURY, 1n, 3),
      topics: [
        '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925',
        pad(PAYER),
        pad(TREASURY),
      ] as Hex[],
    };
    expect(transfersOf(receiptWith([approval]), TOKEN)).toEqual([]);
  });
});

describe('assessPayment', () => {
  it('pays the recorded transfer exactly', () => {
    expect(assessPayment(expected, recorded, settled, rules)).toEqual({
      kind: 'paid',
      transfer: { logIndex: 0, value: 20_000_000n },
      surplus: 0n,
    });
  });

  it('waits for the receipt, then for confirmations', () => {
    expect(assessPayment(expected, null, settled, rules)).toEqual({ kind: 'not_found' });
    expect(
      assessPayment(expected, recorded, { head: recorded.blockNumber + 1n, blockTime }, rules),
    ).toEqual({ kind: 'confirming', confirmations: 2 });
    expect(
      assessPayment(expected, recorded, { head: recorded.blockNumber + 2n, blockTime }, rules).kind,
    ).toBe('paid');
  });

  it('fails a reverted tx and one without a transfer to the treasury', () => {
    const ok = transferLog(PAYER, TREASURY, 990_000n, 0);
    expect(assessPayment(synthetic, receiptWith([ok], 'reverted'), onTime, rules)).toEqual({
      kind: 'failed',
      reason: 'reverted',
    });
    expect(
      assessPayment(
        synthetic,
        receiptWith([transferLog(PAYER, OTHER, 990_000n, 0)]),
        onTime,
        rules,
      ),
    ).toEqual({ kind: 'failed', reason: 'no_transfer' });
    // Same transfer from another token contract does not count.
    expect(
      assessPayment(
        synthetic,
        receiptWith([transferLog(PAYER, TREASURY, 990_000n, 0, OTHER)]),
        onTime,
        rules,
      ),
    ).toEqual({ kind: 'failed', reason: 'no_transfer' });
  });

  it('sends money from someone else, too little, or too late to review', () => {
    expect(
      assessPayment(
        synthetic,
        receiptWith([transferLog(OTHER, TREASURY, 990_000n, 0)]),
        onTime,
        rules,
      ),
    ).toEqual({ kind: 'review', reason: 'payer_mismatch' });
    // Two smaller transfers are not summed: never partial credit.
    expect(
      assessPayment(
        synthetic,
        receiptWith([
          transferLog(PAYER, TREASURY, 500_000n, 1),
          transferLog(PAYER, TREASURY, 490_000n, 2),
        ]),
        onTime,
        rules,
      ),
    ).toEqual({ kind: 'review', reason: 'underpaid', transfer: { logIndex: 1, value: 500_000n } });
    const late = { head: 102n, blockTime: new Date('2026-12-25T12:16:01Z') };
    expect(
      assessPayment(
        synthetic,
        receiptWith([transferLog(PAYER, TREASURY, 990_000n, 4)]),
        late,
        rules,
      ),
    ).toEqual({ kind: 'review', reason: 'late', transfer: { logIndex: 4, value: 990_000n } });
    // Within the grace period it is still on time.
    const grace = { head: 102n, blockTime: new Date('2026-12-25T12:15:59Z') };
    expect(
      assessPayment(
        synthetic,
        receiptWith([transferLog(PAYER, TREASURY, 990_000n, 4)]),
        grace,
        rules,
      ).kind,
    ).toBe('paid');
  });

  it('pays an overpayment and reports the surplus; picks the transfer that covers it', () => {
    expect(
      assessPayment(
        synthetic,
        receiptWith([
          // A fee-currency debit or another transfer in the same tx is ignored.
          transferLog(PAYER, OTHER, 5_000n, 0),
          transferLog(PAYER, TREASURY, 100n, 1),
          transferLog(PAYER, TREASURY, 1_000_000n, 2),
        ]),
        onTime,
        rules,
      ),
    ).toEqual({ kind: 'paid', transfer: { logIndex: 2, value: 1_000_000n }, surplus: 10_000n });
  });

  it('compares addresses case-insensitively', () => {
    const upper: ExpectedPayment = {
      ...synthetic,
      payer: PAYER.toUpperCase().replace('0X', '0x') as `0x${string}`,
    };
    expect(
      assessPayment(upper, receiptWith([transferLog(PAYER, TREASURY, 990_000n, 0)]), onTime, rules)
        .kind,
    ).toBe('paid');
  });
});

describe('paymentRetryDelayMs', () => {
  it('doubles from 2 s and caps at 60 s, covering the 30 min receipt wait', () => {
    expect([1, 2, 3, 5, 6, 10].map(paymentRetryDelayMs)).toEqual([
      2_000, 4_000, 8_000, 32_000, 60_000, 60_000,
    ]);
    let total = 0;
    for (let n = 1; n < 45; n += 1) total += paymentRetryDelayMs(n);
    expect(total).toBeGreaterThan(30 * 60_000);
  });
});
