import {
  achievementRegistryAbi,
  manifest,
  walletProofAbi,
  type ContractName,
  type ContractsManifest,
} from '@wordplay/contracts';
import { parseAbiItem, type AbiEvent, type Address } from 'viem';
import type { IndexerStream } from './indexer.ts';

/** Stream names are cursor keys: never rename one (Backend PRD §13). */
export const STREAMS = {
  walletProof: 'walletProof',
  achievementRegistry: 'achievementRegistry',
  treasuryTransfers: 'treasuryTransfers',
} as const;

const TRANSFER = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);

const eventsOf = (abi: readonly { type: string }[]): AbiEvent[] =>
  abi.filter((item): item is AbiEvent => item.type === 'event');

/**
 * The deploy block recorded in `@wordplay/contracts` for this address on this chain, so a
 * new stream starts where the contract's history starts.
 */
export function deployBlockOf(
  chainId: number,
  name: ContractName,
  address: Address,
  source: ContractsManifest = manifest,
): bigint | undefined {
  const deployment =
    source.deployments[`${chainId}` as keyof ContractsManifest['deployments']]?.[name];
  if (deployment?.address.toLowerCase() !== address.toLowerCase()) return undefined;
  return BigInt(deployment.blockNumber);
}

/**
 * The streams this deployment indexes (Backend PRD §13): `WalletProof.Proved`, every
 * `AchievementRegistry` event (incl. role, admin and pause events) and ERC-20 `Transfer`s
 * of the accepted tokens into the treasury. A stream whose address is unset is skipped.
 */
export function indexerStreams(input: {
  chainId: number;
  walletProof?: Address | undefined;
  achievementRegistry?: Address | undefined;
  treasury?: Address | undefined;
  tokens: readonly Address[];
  startBlock?: number | undefined;
  source?: ContractsManifest;
}): IndexerStream[] {
  const configured = input.startBlock === undefined ? undefined : BigInt(input.startBlock);
  const streams: IndexerStream[] = [];
  if (input.walletProof !== undefined) {
    streams.push({
      name: STREAMS.walletProof,
      address: [input.walletProof],
      events: eventsOf(walletProofAbi),
      startBlock:
        configured ?? deployBlockOf(input.chainId, 'WalletProof', input.walletProof, input.source),
    });
  }
  if (input.achievementRegistry !== undefined) {
    streams.push({
      name: STREAMS.achievementRegistry,
      address: [input.achievementRegistry],
      events: eventsOf(achievementRegistryAbi),
      startBlock:
        configured ??
        deployBlockOf(
          input.chainId,
          'AchievementRegistry',
          input.achievementRegistry,
          input.source,
        ),
    });
  }
  if (input.treasury !== undefined && input.tokens.length > 0) {
    streams.push({
      name: STREAMS.treasuryTransfers,
      address: input.tokens,
      events: [TRANSFER],
      args: { to: input.treasury },
      startBlock: configured,
    });
  }
  return streams;
}
