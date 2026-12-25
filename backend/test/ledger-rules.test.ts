import { describe, expect, it } from 'vitest';
import {
  applyEntries,
  MAX_GEM_ENTRY,
  requestHash,
  splitSpend,
  validatePosting,
  type GemBalance,
} from '../src/modules/economy/ledger-rules.ts';

const bal = (purchased: bigint, earned: bigint, promo: bigint): GemBalance => ({
  purchased,
  earned,
  promo,
});
const system = { type: 'system' } as const;

describe('splitSpend (D-11: promo → earned → purchased)', () => {
  it('takes promo first, then earned, then purchased', () => {
    expect(splitSpend(bal(100n, 20n, 5n), 30n)).toEqual([
      { bucket: 'promo', amount: -5n },
      { bucket: 'earned', amount: -20n },
      { bucket: 'purchased', amount: -5n },
    ]);
    expect(splitSpend(bal(100n, 20n, 5n), 3n)).toEqual([{ bucket: 'promo', amount: -3n }]);
    expect(splitSpend(bal(10n, 0n, 0n), 10n)).toEqual([{ bucket: 'purchased', amount: -10n }]);
  });

  it('refuses what the balance does not cover, and non-positive amounts', () => {
    expect(splitSpend(bal(1n, 1n, 1n), 4n)).toBeNull();
    expect(() => splitSpend(bal(1n, 0n, 0n), 0n)).toThrow();
    expect(() => splitSpend(bal(1n, 0n, 0n), -1n)).toThrow();
  });

  it('never leaves a bucket negative', () => {
    for (let amount = 1n; amount <= 9n; amount++) {
      const b = bal(3n, 3n, 3n);
      const entries = splitSpend(b, amount);
      expect(entries).not.toBeNull();
      const next = applyEntries(b, entries ?? []);
      expect(next.purchased + next.earned + next.promo).toBe(9n - amount);
      expect([next.purchased, next.earned, next.promo].every((v) => v >= 0n)).toBe(true);
    }
  });
});

describe('validatePosting', () => {
  const ok = { idempotencyKey: 'k', actor: system };

  it('accepts each type on its own buckets and sign', () => {
    expect(() => {
      validatePosting({
        ...ok,
        type: 'purchase_credit',
        entries: [{ bucket: 'purchased', amount: 100n }],
      });
    }).not.toThrow();
    expect(() => {
      validatePosting({
        ...ok,
        type: 'reward_credit',
        entries: [{ bucket: 'earned', amount: 5n }],
      });
    }).not.toThrow();
    expect(() => {
      validatePosting({
        type: 'admin_adjustment',
        idempotencyKey: 'k',
        actor: { type: 'admin', id: 'a1' },
        entries: [
          { bucket: 'earned', amount: -5n },
          { bucket: 'promo', amount: 2n },
        ],
      });
    }).not.toThrow();
  });

  it.each([
    ['wrong bucket', { type: 'purchase_credit', entries: [{ bucket: 'earned', amount: 1n }] }],
    ['wrong sign', { type: 'reward_credit', entries: [{ bucket: 'earned', amount: -1n }] }],
    ['zero', { type: 'promo_credit', entries: [{ bucket: 'promo', amount: 0n }] }],
    ['no entries', { type: 'promo_credit', entries: [] }],
    [
      'bucket twice',
      {
        type: 'reward_credit',
        entries: [
          { bucket: 'earned', amount: 1n },
          { bucket: 'earned', amount: 1n },
        ],
      },
    ],
    [
      'too large',
      { type: 'promo_credit', entries: [{ bucket: 'promo', amount: MAX_GEM_ENTRY + 1n }] },
    ],
    [
      'adjustment by the system',
      { type: 'admin_adjustment', entries: [{ bucket: 'promo', amount: 1n }] },
    ],
    [
      'reversal without target',
      { type: 'refund_reversal', entries: [{ bucket: 'purchased', amount: -1n }] },
    ],
    [
      'reversal of earned gems',
      { type: 'refund_reversal', reversesId: 'x', entries: [{ bucket: 'earned', amount: -1n }] },
    ],
  ] as const)('refuses %s', (_name, posting) => {
    expect(() => {
      validatePosting({ ...ok, ...posting });
    }).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });

  it('refuses a nameless player and a named system', () => {
    const entries = [{ bucket: 'promo', amount: 1n }] as const;
    expect(() => {
      validatePosting({
        type: 'promo_credit',
        idempotencyKey: 'k',
        entries,
        actor: { type: 'player' },
      });
    }).toThrow();
    expect(() => {
      validatePosting({
        type: 'promo_credit',
        idempotencyKey: 'k',
        entries,
        actor: { type: 'system', id: 'x' },
      });
    }).toThrow();
    expect(() => {
      validatePosting({ type: 'promo_credit', idempotencyKey: '', entries, actor: system });
    }).toThrow();
  });
});

describe('requestHash', () => {
  it('ignores key order and undefined, and tells bigints apart', () => {
    expect(requestHash({ a: 1n, b: { y: 2, x: undefined } })).toBe(
      requestHash({ b: { y: 2 }, a: 1n }),
    );
    expect(requestHash({ a: 1n })).not.toBe(requestHash({ a: 2n }));
    expect(requestHash({ a: 1n })).not.toBe(requestHash({ a: '1n' }));
  });
});
