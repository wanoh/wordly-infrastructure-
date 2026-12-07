import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recordDeployment } from '../scripts/lib/record.ts';

const confirm = {
  futureId: 'WalletProofModule#WalletProof',
  hash: `0x${'A'.repeat(64)}`,
  networkInteractionId: 1,
  receipt: {
    blockHash: `0x${'b'.repeat(64)}`,
    blockNumber: 4242,
    contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
    logs: [],
    status: 'SUCCESS',
  },
  type: 'TRANSACTION_CONFIRM',
};
const journal = [{ type: 'DEPLOYMENT_INITIALIZE' }, confirm, { type: 'SUCCESS' }]
  .map((e) => JSON.stringify(e))
  .join('\n');
const base = {
  journal,
  contract: 'WalletProof' as const,
  futureId: 'WalletProofModule#WalletProof',
  compiler: 'solc 0.8.39',
  commit: 'abcdef1234567',
};

describe('recordDeployment', () => {
  it('writes address, tx, block, compiler and commit for Celo Sepolia', () => {
    assert.deepEqual(recordDeployment({ ...base, chainId: 11142220 }), {
      chainId: 11142220,
      contracts: {
        WalletProof: {
          address: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
          txHash: `0x${'a'.repeat(64)}`,
          blockNumber: 4242,
          compiler: 'solc 0.8.39',
          commit: 'abcdef1234567',
        },
      },
    });
  });

  it('keeps other contracts already recorded for the chain', () => {
    const existing = recordDeployment({ ...base, chainId: 42220 });
    const next = recordDeployment({
      ...base,
      chainId: 42220,
      contract: 'AchievementRegistry',
      futureId: 'WalletProofModule#WalletProof',
      existing,
    });
    assert.deepEqual(Object.keys(next.contracts).sort(), ['AchievementRegistry', 'WalletProof']);
  });

  it('SC-005: refuses unknown chains (incl. retired Alfajores and local)', () => {
    for (const chainId of [44787, 31337, 1]) {
      assert.throws(() => recordDeployment({ ...base, chainId }), /Refusing chain/);
    }
  });

  it('refuses missing or failed deployments and bad commits', () => {
    assert.throws(
      () => recordDeployment({ ...base, chainId: 11142220, futureId: 'Other#X' }),
      /No confirmed transaction/,
    );
    const failed = JSON.stringify({
      ...confirm,
      receipt: { ...confirm.receipt, status: 'FAILURE' },
    });
    assert.throws(
      () => recordDeployment({ ...base, chainId: 11142220, journal: failed }),
      /did not succeed/,
    );
    assert.throws(
      () => recordDeployment({ ...base, chainId: 11142220, commit: 'not a sha' }),
      /git sha/,
    );
  });
});
