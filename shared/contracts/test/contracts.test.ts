import { describe, expect, it } from 'vitest';
import {
  celo,
  celoSepolia,
  getDeployment,
  isSupportedChainId,
  manifest,
  type ContractsManifest,
} from '../src/index.js';

const fixture: ContractsManifest = {
  schemaVersion: 1,
  compiler: { solc: '0.8.39', evmVersion: 'cancun' },
  contracts: { WalletProof: { sourceName: 'contracts/WalletProof.sol', abiSha256: 'x' } },
  deployments: {
    '11142220': {
      WalletProof: {
        address: '0xabcdef0123456789abcdef0123456789abcdef01',
        txHash: `0x${'1'.repeat(64)}`,
        blockNumber: 1,
        compiler: '0.8.39',
        commit: 'abc',
      },
    },
  },
};

describe('@wordplay/contracts', () => {
  it('re-exports viem Celo chains with the expected ids', () => {
    expect(celo.id).toBe(42220);
    expect(celoSepolia.id).toBe(11142220);
  });

  it('recognises only Celo mainnet and Celo Sepolia', () => {
    expect(isSupportedChainId(42220)).toBe(true);
    expect(isSupportedChainId(11142220)).toBe(true);
    expect(isSupportedChainId(44787)).toBe(false);
    expect(isSupportedChainId(31337)).toBe(false);
  });

  it('returns a deployment when present', () => {
    expect(getDeployment(11142220, 'WalletProof', fixture).address).toBe(
      '0xabcdef0123456789abcdef0123456789abcdef01',
    );
  });

  it('throws for unsupported chains and missing deployments', () => {
    expect(() => getDeployment(44787, 'WalletProof', fixture)).toThrow(/Unsupported chain/);
    expect(() => getDeployment(42220, 'WalletProof', fixture)).toThrow(/not deployed/);
    expect(() => getDeployment(11142220, 'AchievementRegistry', fixture)).toThrow(/not deployed/);
  });

  it('ships the generated manifest', () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.compiler.solc).toMatch(/^0\.8\.\d+$/);
  });
});
