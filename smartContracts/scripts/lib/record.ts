import {
  SUPPORTED_CHAIN_IDS,
  type ContractName,
  type Deployment,
  type DeploymentFile,
} from './export.ts';

/**
 * Turns an Ignition deployment (journal.jsonl) into `deployments/<chainId>.json`
 * (Smart Contracts PRD §6: address, tx, block, compiler, commit sha). Pure; SC-005: refuses
 * chains other than Celo mainnet and Celo Sepolia.
 */
export function recordDeployment(input: {
  chainId: number;
  journal: string;
  contract: ContractName;
  futureId: string;
  compiler: string;
  commit: string;
  existing?: DeploymentFile | undefined;
}): DeploymentFile {
  if (!(SUPPORTED_CHAIN_IDS as readonly number[]).includes(input.chainId)) {
    throw new Error(
      `Refusing chain ${String(input.chainId)}: only ${SUPPORTED_CHAIN_IDS.join(', ')} are supported`,
    );
  }
  if (!/^[0-9a-f]{7,40}$/u.test(input.commit)) throw new Error('commit must be a git sha');
  let confirm: Record<string, unknown> | undefined;
  for (const line of input.journal.split('\n')) {
    if (line.trim() === '') continue;
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (entry['type'] === 'TRANSACTION_CONFIRM' && entry['futureId'] === input.futureId) {
      confirm = entry;
    }
  }
  if (confirm === undefined) throw new Error(`No confirmed transaction for ${input.futureId}`);
  const receipt = confirm['receipt'] as Record<string, unknown> | undefined;
  const address = receipt?.['contractAddress'];
  const blockNumber = receipt?.['blockNumber'];
  const txHash = confirm['hash'];
  if (receipt?.['status'] !== 'SUCCESS') throw new Error(`${input.futureId} did not succeed`);
  if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/u.test(address)) {
    throw new Error('receipt has no contract address');
  }
  if (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/u.test(txHash)) {
    throw new Error('missing transaction hash');
  }
  if (typeof blockNumber !== 'number' || !Number.isInteger(blockNumber)) {
    throw new Error('missing block number');
  }
  const deployment: Deployment = {
    address: address.toLowerCase(),
    txHash: txHash.toLowerCase(),
    blockNumber,
    compiler: input.compiler,
    commit: input.commit,
  };
  return {
    chainId: input.chainId,
    contracts: { ...input.existing?.contracts, [input.contract]: deployment },
  };
}
