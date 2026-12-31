import { achievementRegistryAbi, claimIdOf } from '@wordplay/contracts';
import {
  encodeFunctionData,
  zeroHash,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
} from 'viem';
import type { RelayerService, SentTransaction } from './relayer.ts';

/** `AchievementRegistry.MAX_BATCH` (Smart Contracts PRD §4.2). */
export const ATTEST_BATCH_MAX = 50;

/** One attestation, as the contract takes it. `subject` is `0x0…0` unless the player opted in. */
export interface AttestItem {
  playerRef: Hex;
  achievementId: Hex;
  periodKey: bigint;
  subject: Address;
}

export interface AttestBatchResult {
  /** Claim ids sent in this transaction. */
  sent: Hex[];
  /** Claim ids the registry already holds (attested, possibly revoked): not sent. */
  alreadyOnChain: Hex[];
  /** `null` when nothing was left to send. */
  tx: SentTransaction | null;
}

/**
 * Sends `attestBatch` through the relayer (Backend PRD §12): at most 50 items, each
 * checked on-chain first so a claim that already landed (e.g. a retry after a lost
 * response) is never sent again. The contract skips duplicates too; this saves the fee.
 */
export class AttestationSender {
  readonly #client: PublicClient<Transport, Chain>;
  readonly #relayer: RelayerService;
  readonly #registry: Address;

  constructor(options: {
    client: PublicClient<Transport, Chain>;
    relayer: RelayerService;
    registry: Address;
  }) {
    this.#client = options.client;
    this.#relayer = options.relayer;
    this.#registry = options.registry;
  }

  /** True when the registry holds this claim (attested; revoked counts too). */
  async isOnChain(claimId: Hex): Promise<boolean> {
    const [playerRef] = await this.#client.readContract({
      address: this.#registry,
      abi: achievementRegistryAbi,
      functionName: 'attestations',
      args: [claimId],
    });
    return playerRef !== zeroHash;
  }

  async send(items: readonly AttestItem[]): Promise<AttestBatchResult> {
    if (items.length === 0 || items.length > ATTEST_BATCH_MAX) {
      throw new RangeError(`attestBatch takes 1–${String(ATTEST_BATCH_MAX)} items`);
    }
    const withIds = items.map((item) => ({
      item,
      claimId: claimIdOf(item.playerRef, item.achievementId, item.periodKey),
    }));
    const onChain = await Promise.all(withIds.map((x) => this.isOnChain(x.claimId)));
    const seen = new Set<Hex>();
    const toSend = withIds.filter((x, i) => {
      if (onChain[i] === true || seen.has(x.claimId)) return false;
      seen.add(x.claimId);
      return true;
    });
    const alreadyOnChain = withIds.filter((_, i) => onChain[i] === true).map((x) => x.claimId);
    if (toSend.length === 0) return { sent: [], alreadyOnChain, tx: null };
    const data = encodeFunctionData({
      abi: achievementRegistryAbi,
      functionName: 'attestBatch',
      args: [toSend.map((x) => x.item)],
    });
    const sent = toSend.map((x) => x.claimId);
    const tx = await this.#relayer.send({
      purpose: 'attest_batch',
      to: this.#registry,
      data,
      payload: { claimIds: sent },
    });
    return { sent, alreadyOnChain, tx };
  }
}
