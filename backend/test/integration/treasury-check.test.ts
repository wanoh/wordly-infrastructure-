import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createChainReader } from '../../src/infra/chain.ts';
import { PaymentTokens, treasuryProblems } from '../../src/modules/payments/payment-tokens.ts';
import { startLocalChain, type LocalChain } from '../helpers/local-chain.ts';

/**
 * M5-8: the boot treasury check reads the real chain through viem: a key (no code), a
 * contract that is not a Safe, and Safes above and below the threshold.
 */
describe('treasury check against a local chain', () => {
  let chain: LocalChain;
  let reader: ReturnType<typeof createChainReader>;

  beforeAll(async () => {
    chain = await startLocalChain();
    reader = createChainReader({ chainId: 11142220, rpcUrl: chain.url });
  }, 180_000);

  afterAll(async () => {
    await chain.stop();
  });

  const owners = () => chain.accounts.slice(1, 4);

  it('tells a key, a contract and a Safe apart', async () => {
    const key = chain.accounts[5] ?? '0x';
    expect(await reader.treasuryInfo(key)).toEqual({ kind: 'eoa' });
    const token = await chain.deployToken('USDC', 6);
    expect(await reader.treasuryInfo(token)).toEqual({ kind: 'contract' });
    const safe = await chain.deploySafe(owners(), 2);
    expect(await reader.treasuryInfo(safe)).toEqual({
      kind: 'safe',
      version: '1.4.1',
      threshold: 2,
      owners: 3,
    });
  });

  it('verifies payments only with a Safe at or above the threshold', async () => {
    const token = await chain.deployToken('USDC', 6);
    const tokens = [{ symbol: 'USDC', address: token, decimals: 6 }];
    const check = async (treasury: `0x${string}`) => {
      const t = new PaymentTokens({
        tokens,
        reader,
        treasury: { address: treasury, reader, minThreshold: 2 },
      });
      return { state: await t.verify(), mismatches: t.mismatches };
    };

    expect(await check(await chain.deploySafe(owners(), 2))).toEqual({
      state: 'verified',
      mismatches: [],
    });
    const weak = await check(await chain.deploySafe(owners(), 1));
    expect(weak.state).toBe('mismatch');
    expect(weak.mismatches[0]).toMatch(/threshold is 1 of 3, below TREASURY_MIN_THRESHOLD 2/u);
    const key = await check(chain.accounts[6] ?? '0x');
    expect(key.state).toBe('mismatch');
    expect(key.mismatches[0]).toMatch(/never a key/u);
  });

  it('an unreachable RPC leaves the check pending, not failed', async () => {
    const down = createChainReader({ chainId: 11142220, rpcUrl: 'http://127.0.0.1:9' });
    const t = new PaymentTokens({
      tokens: [{ symbol: 'USDC', address: chain.accounts[7] ?? '0x', decimals: 6 }],
      reader: { tokenMetadata: () => Promise.resolve({ symbol: 'USDC', decimals: 6 }) },
      treasury: { address: chain.accounts[7] ?? '0x', reader: down, minThreshold: 2 },
    });
    await expect(t.verify()).rejects.toThrow();
    expect(t.state).toBe('unverified');
  });

  it('describes problems with addresses and counts only', () => {
    const address = '0x1111111111111111111111111111111111111111';
    expect(
      treasuryProblems(address, { kind: 'safe', version: '1.4.1', threshold: 3, owners: 5 }, 2),
    ).toEqual([]);
    expect(treasuryProblems(address, { kind: 'contract' }, 2)[0]).toMatch(/not a Safe/u);
  });
});
