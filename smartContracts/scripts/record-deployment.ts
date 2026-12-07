import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { EVM_VERSION, SOLC_VERSION } from '../compiler.ts';
import { EXPORTED_CONTRACTS, type ContractName, type DeploymentFile } from './lib/export.ts';
import { recordDeployment } from './lib/record.ts';

/**
 * After `hardhat ignition deploy … --network celoSepolia --verify`, writes
 * `deployments/<chainId>.json` from Ignition's journal. Then run `pnpm export`.
 *   node --experimental-strip-types scripts/record-deployment.ts --chain 11142220 --contract WalletProof
 */
const { values } = parseArgs({
  options: { chain: { type: 'string' }, contract: { type: 'string' } },
});
const chainId = Number(values.chain);
const contract = values.contract as ContractName;
if (!(EXPORTED_CONTRACTS as readonly string[]).includes(contract)) {
  throw new Error(`--contract must be one of ${EXPORTED_CONTRACTS.join(', ')}`);
}
const root = join(import.meta.dirname, '..');
const journal = readFileSync(
  join(root, 'ignition', 'deployments', `chain-${String(chainId)}`, 'journal.jsonl'),
  'utf8',
);
const target = join(root, 'deployments', `${String(chainId)}.json`);
const existing = existsSync(target)
  ? (JSON.parse(readFileSync(target, 'utf8')) as DeploymentFile)
  : undefined;
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const file = recordDeployment({
  chainId,
  journal,
  contract,
  futureId: `${contract}Module#${contract}`,
  compiler: `solc ${SOLC_VERSION} (${EVM_VERSION}, optimizer 200)`,
  commit,
  existing,
});
writeFileSync(target, `${JSON.stringify(file, null, 2)}\n`);
process.stdout.write(`wrote deployments/${String(chainId)}.json (${contract})\n`);
