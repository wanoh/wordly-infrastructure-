import { describe, expect, it, vi } from 'vitest';
import type { TokenReader } from '../src/infra/chain.ts';
import {
  amountUnitsFor,
  assertPaymentTokens,
  PaymentTokenMismatchError,
  PaymentTokens,
} from '../src/modules/payments/payment-tokens.ts';

const USDM = {
  symbol: 'USDm',
  address: '0xde9e4c3ce781b4ba68120d6261cbad65ce0ab00b',
  decimals: 18,
} as const;
const USDT = {
  symbol: 'USD₮',
  address: '0xd077a400968890eacc75cdc901f0356c943e4fdb',
  decimals: 6,
} as const;

const chainWith = (meta: Record<string, { symbol: string; decimals: number }>) => {
  const tokenMetadata = vi.fn((address: string) => {
    const m = meta[address];
    return m === undefined ? Promise.reject(new Error('no contract')) : Promise.resolve(m);
  });
  const reader: TokenReader = { tokenMetadata };
  return Object.assign(reader, { calls: tokenMetadata });
};

describe('amountUnitsFor', () => {
  it('scales US cents to token base units', () => {
    expect(amountUnitsFor(99, 18)).toBe(990_000_000_000_000_000n);
    expect(amountUnitsFor(499, 6)).toBe(4_990_000n);
    expect(amountUnitsFor(1, 2)).toBe(1n);
  });

  it('rejects decimals below 2 and non-positive prices', () => {
    expect(() => amountUnitsFor(99, 1)).toThrow(RangeError);
    expect(() => amountUnitsFor(0, 6)).toThrow(RangeError);
    expect(() => amountUnitsFor(1.5, 6)).toThrow(RangeError);
  });
});

describe('assertPaymentTokens', () => {
  it('passes when symbol and decimals match the contracts', async () => {
    const chain = chainWith({ [USDM.address]: USDM, [USDT.address]: USDT });
    await expect(assertPaymentTokens([USDM, USDT], chain)).resolves.toBeUndefined();
  });

  it('reports every mismatch', async () => {
    const chain = chainWith({
      [USDM.address]: { symbol: 'cUSD', decimals: 18 },
      [USDT.address]: { symbol: 'USD₮', decimals: 18 },
    });
    const err = await assertPaymentTokens([USDM, USDT], chain).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentTokenMismatchError);
    expect((err as PaymentTokenMismatchError).mismatches).toHaveLength(2);
  });

  it('lets an RPC failure through as is', async () => {
    const chain = chainWith({});
    await expect(assertPaymentTokens([USDM], chain)).rejects.toThrow('no contract');
  });
});

describe('PaymentTokens', () => {
  it('is disabled without a reader or tokens', async () => {
    const tokens = new PaymentTokens({ tokens: [USDM], reader: undefined });
    expect(tokens.state).toBe('disabled');
    expect(await tokens.usable()).toBeNull();
    expect(new PaymentTokens({ tokens: [], reader: chainWith({}) }).state).toBe('disabled');
  });

  it('offers tokens only once verified', async () => {
    const tokens = new PaymentTokens({
      tokens: [USDM],
      reader: chainWith({ [USDM.address]: USDM }),
    });
    expect(tokens.state).toBe('unverified');
    expect(await tokens.usable()).toEqual([USDM]);
    expect(tokens.state).toBe('verified');
  });

  it('makes a mismatch final', async () => {
    const reader = chainWith({ [USDM.address]: { symbol: 'USDm', decimals: 6 } });
    const tokens = new PaymentTokens({ tokens: [USDM], reader });
    expect(await tokens.verify()).toBe('mismatch');
    expect(tokens.mismatches[0]).toContain('decimals is 6');
    expect(await tokens.usable()).toBeNull();
    expect(reader.calls).toHaveBeenCalledTimes(1);
  });

  it('retries an unreachable chain at most once per interval', async () => {
    let now = 0;
    let up = false;
    const calls = vi.fn(() => (up ? Promise.resolve(USDM) : Promise.reject(new Error('timeout'))));
    const reader: TokenReader = { tokenMetadata: calls };
    const tokens = new PaymentTokens({ tokens: [USDM], reader, retrySeconds: 30, now: () => now });
    await expect(tokens.verify()).rejects.toThrow('timeout');
    expect(tokens.state).toBe('unverified');

    now = 10_000;
    up = true;
    expect(await tokens.usable()).toBeNull();
    expect(calls).toHaveBeenCalledTimes(1);

    now = 30_000;
    expect(await tokens.usable()).toEqual([USDM]);
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight assertion', async () => {
    const reader = chainWith({ [USDM.address]: USDM });
    const tokens = new PaymentTokens({ tokens: [USDM], reader });
    await Promise.all([tokens.verify(), tokens.verify(), tokens.usable()]);
    expect(reader.calls).toHaveBeenCalledTimes(1);
  });
});
