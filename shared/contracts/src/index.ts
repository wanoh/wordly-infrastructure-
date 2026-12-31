import { manifest } from './generated/manifest.js';
import {
  SUPPORTED_CHAIN_IDS,
  type ContractName,
  type ContractsManifest,
  type Deployment,
  type SupportedChainId,
} from './types.js';

export { celo, celoSepolia } from 'viem/chains';
export * from './generated/abis.js';
export { CLAIM_DOMAIN, claimIdOf } from './claim-id.js';
export { manifest };
export * from './types.js';

export function isSupportedChainId(chainId: number): chainId is SupportedChainId {
  return (SUPPORTED_CHAIN_IDS as readonly number[]).includes(chainId);
}

/**
 * Address of a deployed contract on a supported chain. Throws instead of returning
 * undefined: clients must never send a transaction to an unknown chain or address
 * (MiniPay PRD §11).
 */
export function getDeployment(
  chainId: number,
  name: ContractName,
  source: ContractsManifest = manifest,
): Deployment {
  if (!isSupportedChainId(chainId)) {
    throw new Error(`Unsupported chain ${String(chainId)}`);
  }
  const deployment = source.deployments[`${chainId}`]?.[name];
  if (!deployment) throw new Error(`${name} is not deployed on chain ${String(chainId)}`);
  return deployment;
}
