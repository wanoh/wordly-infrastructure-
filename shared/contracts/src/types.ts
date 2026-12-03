export type ContractName = 'WalletProof' | 'AchievementRegistry';

/** Supported chains (CLAUDE.md rule 10). */
export const SUPPORTED_CHAIN_IDS = [42220, 11142220] as const;
export type SupportedChainId = (typeof SUPPORTED_CHAIN_IDS)[number];

export interface Deployment {
  address: `0x${string}`;
  txHash: `0x${string}`;
  blockNumber: number;
  compiler: string;
  commit: string;
}

export interface ContractsManifest {
  schemaVersion: 1;
  compiler: { solc: string; evmVersion: string };
  contracts: Partial<Record<ContractName, { sourceName: string; abiSha256: string }>>;
  deployments: Partial<Record<`${SupportedChainId}`, Partial<Record<ContractName, Deployment>>>>;
}
