import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildExport } from '../scripts/lib/export.ts';

const abi = [
  { type: 'function', name: 'prove', inputs: [], outputs: [], stateMutability: 'nonpayable' },
];
const artifact = { contractName: 'WalletProof', sourceName: 'contracts/WalletProof.sol', abi };
const deployment = {
  address: '0xABCDEF0123456789abcdef0123456789ABCDEF01',
  txHash: `0x${'1'.repeat(64)}`,
  blockNumber: 123,
  compiler: '0.8.39',
  commit: 'deadbeef',
};
const base = { solcVersion: '0.8.39', evmVersion: 'cancun' };

describe('buildExport', () => {
  it('produces an empty but valid manifest before any contract exists', () => {
    const out = buildExport({ ...base, artifacts: [], deploymentFiles: [] });
    assert.deepEqual(JSON.parse(out.manifestJson), {
      schemaVersion: 1,
      compiler: { solc: '0.8.39', evmVersion: 'cancun' },
      contracts: {},
      deployments: {},
    });
    assert.match(out.abisTs, /export \{\};/);
  });

  it('exports ABIs as const and lowercases deployed addresses', () => {
    const out = buildExport({
      ...base,
      artifacts: [artifact, { ...artifact, sourceName: 'test/Fake.t.sol', contractName: 'Fake' }],
      deploymentFiles: [
        {
          fileName: '11142220.json',
          data: { chainId: 11142220, contracts: { WalletProof: deployment } },
        },
      ],
    });
    assert.match(out.abisTs, /export const walletProofAbi = \[[\s\S]*\] as const;/);
    assert.doesNotMatch(out.abisTs, /Fake/);
    const manifest = JSON.parse(out.manifestJson) as {
      deployments: Record<string, Record<string, { address: string }>>;
      contracts: Record<string, { abiSha256: string }>;
    };
    assert.equal(
      manifest.deployments['11142220']?.['WalletProof']?.address,
      deployment.address.toLowerCase(),
    );
    assert.match(manifest.contracts['WalletProof']?.abiSha256 ?? '', /^[0-9a-f]{64}$/);
  });

  it('is deterministic', () => {
    const input = { ...base, artifacts: [artifact], deploymentFiles: [] };
    assert.deepEqual(buildExport(input), buildExport(input));
  });

  for (const [label, file, pattern] of [
    [
      'Alfajores (retired)',
      { fileName: '44787.json', data: { chainId: 44787, contracts: {} } },
      /unsupported chainId 44787/,
    ],
    [
      'name mismatch',
      { fileName: '42220.json', data: { chainId: 11142220, contracts: {} } },
      /file name/,
    ],
    [
      'bad address',
      {
        fileName: '42220.json',
        data: { chainId: 42220, contracts: { WalletProof: { ...deployment, address: '0x12' } } },
      },
      /address invalid/,
    ],
    [
      'unknown contract',
      { fileName: '42220.json', data: { chainId: 42220, contracts: { Token: deployment } } },
      /unknown contract Token/,
    ],
    [
      'deployment without artifact',
      {
        fileName: '42220.json',
        data: { chainId: 42220, contracts: { AchievementRegistry: deployment } },
      },
      /no compiled artifact/,
    ],
  ] as const) {
    it(`rejects ${label}`, () => {
      assert.throws(
        () => buildExport({ ...base, artifacts: [artifact], deploymentFiles: [file] }),
        pattern,
      );
    });
  }
});
