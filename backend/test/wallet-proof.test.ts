import { walletProofAbi } from '@wordplay/contracts';
import { encodeEventTopics, keccak256, toHex, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { checkProof, type ProofReceipt } from '../src/modules/identity/wallet-proof.ts';

const CONTRACT = '0x00000000000000000000000000000000000c0de1';
const ACCOUNT = '0xabcdef0123456789abcdef0123456789abcdef01';
const CHALLENGE = keccak256(toHex('challenge'));

const provedLog = (over: { address?: Hex; account?: Hex; challenge?: Hex } = {}) => ({
  address: over.address ?? CONTRACT,
  topics: encodeEventTopics({
    abi: walletProofAbi,
    eventName: 'Proved',
    args: { account: over.account ?? ACCOUNT, challenge: over.challenge ?? CHALLENGE },
  }) as Hex[],
  data: '0x' as Hex,
});

const receipt = (over: Partial<ProofReceipt> = {}): ProofReceipt => ({
  status: 'success',
  to: CONTRACT,
  blockNumber: 100n,
  logs: [provedLog()],
  ...over,
});

const check = (r: ProofReceipt | null, head = 102n) =>
  checkProof({
    receipt: r,
    head,
    contract: CONTRACT,
    account: ACCOUNT,
    challenge: CHALLENGE,
    confirmations: 3,
  });

describe('checkProof (Backend PRD §6.2)', () => {
  it('confirmed once the Proved log matches and N confirmations passed', () => {
    expect(check(receipt(), 102n)).toEqual({ kind: 'confirmed' });
  });

  it('pending while the tx is unknown or not yet deep enough', () => {
    expect(check(null)).toEqual({ kind: 'pending' });
    expect(check(receipt(), 101n)).toEqual({ kind: 'pending' });
  });

  it('a reverted tx fails', () => {
    expect(check(receipt({ status: 'reverted' }))).toEqual({ kind: 'failed', reason: 'tx_failed' });
  });

  it('a tx to another contract fails, even if it carries a look-alike log', () => {
    expect(check(receipt({ to: '0x00000000000000000000000000000000deadbeef' }))).toEqual({
      kind: 'failed',
      reason: 'proof_mismatch',
    });
  });

  it.each<[string, { address?: Hex; account?: Hex; challenge?: Hex }]>([
    ['another account', { account: '0x1111111111111111111111111111111111111111' }],
    ['another challenge', { challenge: keccak256(toHex('other')) }],
    [
      'a log emitted by another contract',
      { address: '0x2222222222222222222222222222222222222222' },
    ],
  ])('a Proved log for %s fails', (_label, over) => {
    expect(check(receipt({ logs: [provedLog(over)] }))).toEqual({
      kind: 'failed',
      reason: 'proof_mismatch',
    });
  });

  it('no log, or an undecodable one, fails', () => {
    expect(check(receipt({ logs: [] }))).toEqual({ kind: 'failed', reason: 'proof_mismatch' });
    expect(
      check(receipt({ logs: [{ address: CONTRACT, topics: [CHALLENGE], data: '0x' }] })),
    ).toEqual({ kind: 'failed', reason: 'proof_mismatch' });
  });

  it('address case does not matter', () => {
    expect(
      checkProof({
        receipt: receipt({ to: CONTRACT.toUpperCase().replace('0X', '0x') as Hex }),
        head: 200n,
        contract: CONTRACT,
        account: ACCOUNT.toUpperCase().replace('0X', '0x') as Hex,
        challenge: CHALLENGE,
        confirmations: 1,
      }),
    ).toEqual({ kind: 'confirmed' });
  });
});
