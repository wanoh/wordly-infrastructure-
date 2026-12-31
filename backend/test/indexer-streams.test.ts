import { manifest, type ContractsManifest } from '@wordplay/contracts';
import { describe, expect, it } from 'vitest';
import { jsonArgs } from '../src/modules/blockchain/indexer.ts';
import { deployBlockOf, indexerStreams, STREAMS } from '../src/modules/blockchain/streams.ts';

const WP = `0x${'a'.repeat(40)}` as const;
const REG = `0x${'b'.repeat(40)}` as const;
const TREASURY = `0x${'c'.repeat(40)}` as const;
const USDC = `0x${'d'.repeat(40)}` as const;

const source: ContractsManifest = {
  ...manifest,
  deployments: {
    '11142220': {
      WalletProof: {
        address: WP,
        txHash: `0x${'1'.repeat(64)}`,
        blockNumber: 1234,
        compiler: 'solc',
        commit: 'abc',
      },
    },
  },
};

describe('indexerStreams (M7-2)', () => {
  it('indexes only what is configured', () => {
    expect(indexerStreams({ chainId: 11142220, tokens: [] })).toEqual([]);
    // A treasury without tokens has nothing to watch.
    expect(indexerStreams({ chainId: 11142220, treasury: TREASURY, tokens: [] })).toEqual([]);
    const all = indexerStreams({
      chainId: 11142220,
      walletProof: WP,
      achievementRegistry: REG,
      treasury: TREASURY,
      tokens: [USDC],
      source,
    });
    expect(all.map((s) => s.name)).toEqual([
      STREAMS.walletProof,
      STREAMS.achievementRegistry,
      STREAMS.treasuryTransfers,
    ]);
  });

  it('watches Proved, every registry event and Transfers into the treasury', () => {
    const [wp, reg, treasury] = indexerStreams({
      chainId: 11142220,
      walletProof: WP,
      achievementRegistry: REG,
      treasury: TREASURY,
      tokens: [USDC],
      source,
    });
    expect(wp?.events.map((e) => e.name)).toEqual(['Proved']);
    expect(reg?.events.map((e) => e.name)).toEqual(
      expect.arrayContaining([
        'AchievementDefined',
        'AchievementAttested',
        'AttestationRevoked',
        'Paused',
        'Unpaused',
        'RoleGranted',
        'RoleRevoked',
        'DefaultAdminTransferScheduled',
      ]),
    );
    expect(treasury).toMatchObject({ address: [USDC], args: { to: TREASURY } });
    expect(treasury?.events.map((e) => e.name)).toEqual(['Transfer']);
  });

  it('starts at the recorded deploy block, unless a start block is configured', () => {
    expect(deployBlockOf(11142220, 'WalletProof', WP, source)).toBe(1234n);
    expect(deployBlockOf(11142220, 'WalletProof', REG, source)).toBeUndefined();
    expect(deployBlockOf(42220, 'WalletProof', WP, source)).toBeUndefined();
    const [wp, reg] = indexerStreams({
      chainId: 11142220,
      walletProof: WP,
      achievementRegistry: REG,
      tokens: [],
      source,
    });
    expect(wp?.startBlock).toBe(1234n);
    expect(reg?.startBlock).toBeUndefined();
    const [configured] = indexerStreams({
      chainId: 11142220,
      walletProof: WP,
      tokens: [],
      startBlock: 99,
      source,
    });
    expect(configured?.startBlock).toBe(99n);
  });

  it('knows the real Sepolia WalletProof deployment', () => {
    const deployed = manifest.deployments['11142220']?.WalletProof;
    if (deployed === undefined) throw new Error('WalletProof not in the manifest');
    expect(deployBlockOf(11142220, 'WalletProof', deployed.address)).toBe(
      BigInt(deployed.blockNumber),
    );
  });
});

describe('jsonArgs', () => {
  it('makes decoded args JSON-safe', () => {
    expect(
      jsonArgs({ value: 10n ** 30n, to: '0xABCdef', name: 'x', list: [1n, '0xFF'], flag: true }),
    ).toEqual({
      value: '1000000000000000000000000000000',
      to: '0xabcdef',
      name: 'x',
      list: ['1', '0xff'],
      flag: true,
    });
  });
});
