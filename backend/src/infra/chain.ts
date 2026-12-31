import type { ChainId } from '@wordplay/schemas';
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  erc20Abi,
  fallback,
  http,
  parseAbi,
  parseAbiItem,
  TransactionReceiptNotFoundError,
  type AbiEvent,
  type Address,
  type Hex,
} from 'viem';
import { celo, celoSepolia } from 'viem/chains';
import type { ProofReceipt } from '../modules/identity/wallet-proof.ts';

/** ERC-20 metadata for the boot-time token assertion (CLAUDE.md rule 6). */
export interface TokenReader {
  tokenMetadata(address: Address): Promise<{ symbol: string; decimals: number }>;
}

/** What wallet proofs (and, in M5-5, payment verification) read. */
export interface ReceiptReader {
  /** `null` while the transaction is unknown or not yet mined. */
  receipt(txHash: Hex): Promise<ProofReceipt | null>;
  blockNumber(): Promise<bigint>;
}

/** An ERC-20 `Transfer` log, as the reconciliation scan sees it. */
export interface TransferLog {
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  from: Address;
  to: Address;
  value: bigint;
}

/** What payment verification and reconciliation read (Backend PRD §10). */
export interface PaymentChainReader extends ReceiptReader {
  blockTime(blockNumber: bigint): Promise<Date>;
  /** `Transfer(*, to)` logs of `token` in `[fromBlock, toBlock]`. */
  transfersTo(input: {
    token: Address;
    to: Address;
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<TransferLog[]>;
}

/**
 * What the treasury address is on-chain: a plain account (a key, never acceptable), some
 * other contract, or a Safe with its version, owner count and threshold.
 */
export type TreasuryInfo =
  | { kind: 'eoa' }
  | { kind: 'contract' }
  | { kind: 'safe'; version: string; threshold: number; owners: number };

export interface TreasuryReader {
  treasuryInfo(address: Address): Promise<TreasuryInfo>;
}

/** A decoded contract log, as the indexer stores it (Backend PRD §13). */
export interface IndexedLog {
  address: Address;
  blockNumber: bigint;
  blockHash: Hex;
  txHash: Hex;
  logIndex: number;
  eventName: string;
  args: Readonly<Record<string, unknown>>;
}

/** What the chain indexer reads. */
export interface IndexerReader {
  blockNumber(): Promise<bigint>;
  /** Hash of the canonical block at this height now. */
  blockHash(blockNumber: bigint): Promise<Hex>;
  /**
   * Logs of `events` emitted by `address` in `[fromBlock, toBlock]`, decoded. With `args`
   * (indexed-argument filter) `events` must hold exactly one event.
   */
  logs(input: {
    address: readonly Address[];
    events: readonly AbiEvent[];
    args?: Readonly<Record<string, unknown>>;
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<IndexedLog[]>;
}

/** Read-only chain access the API needs (wallet proofs, payment tokens, payments). */
export interface ChainReader
  extends PaymentChainReader, TokenReader, TreasuryReader, IndexerReader {}

/** Safe singleton reads (safe-global/safe-deployments v1.4.1 ABI; same in 1.3.0). */
const SAFE_ABI = parseAbi([
  'function VERSION() view returns (string)',
  'function getThreshold() view returns (uint256)',
  'function getOwners() view returns (address[])',
]);

/** The call reached a contract that has no such function (vs. an RPC failure). */
function isNotThatContract(err: unknown): boolean {
  return (
    err instanceof BaseError &&
    err.walk(
      (e) =>
        e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError,
    ) !== null
  );
}

const TRANSFER_EVENT = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);

const CHAINS = { 42220: celo, 11142220: celoSepolia } as const;

/**
 * viem public client over the configured RPC (CLAUDE.md rule 3: viem only), falling back to
 * `fallbackRpcUrl` when the primary fails (Backend PRD §10).
 */
export function createChainReader(options: {
  chainId: ChainId;
  rpcUrl: string;
  fallbackRpcUrl?: string | undefined;
}): ChainReader {
  const primary = http(options.rpcUrl, { timeout: 5_000, retryCount: 1 });
  // Celo's chain definition carries its own formatters, so the client type is inferred.
  const client = createPublicClient({
    chain: CHAINS[options.chainId],
    transport:
      options.fallbackRpcUrl === undefined
        ? primary
        : fallback([primary, http(options.fallbackRpcUrl, { timeout: 5_000, retryCount: 1 })]),
  });
  return {
    async receipt(txHash) {
      try {
        const r = await client.getTransactionReceipt({ hash: txHash });
        return {
          status: r.status,
          to: r.to,
          blockNumber: r.blockNumber,
          logs: r.logs.map((l) => ({
            address: l.address,
            topics: l.topics,
            data: l.data,
            logIndex: l.logIndex,
          })),
        };
      } catch (err) {
        if (err instanceof TransactionReceiptNotFoundError) return null;
        throw err;
      }
    },
    // No cache: viem otherwise reuses the head for ~4 s, undercounting confirmations.
    blockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    async blockTime(blockNumber) {
      const block = await client.getBlock({ blockNumber });
      return new Date(Number(block.timestamp) * 1000);
    },
    async transfersTo({ token, to, fromBlock, toBlock }) {
      const logs = await client.getLogs({
        address: token,
        event: TRANSFER_EVENT,
        args: { to },
        fromBlock,
        toBlock,
        strict: true,
      });
      return logs.map((l) => ({
        txHash: l.transactionHash,
        logIndex: l.logIndex,
        blockNumber: l.blockNumber,
        from: l.args.from,
        to: l.args.to,
        value: l.args.value,
      }));
    },
    async blockHash(blockNumber) {
      const block = await client.getBlock({ blockNumber });
      return block.hash;
    },
    async logs({ address, events, args, fromBlock, toBlock }) {
      const [single] = events;
      if (args !== undefined && (single === undefined || events.length !== 1)) {
        throw new Error('an args filter needs exactly one event');
      }
      const logs =
        args === undefined || single === undefined
          ? await client.getLogs({
              address: [...address],
              events,
              fromBlock,
              toBlock,
              strict: true,
            })
          : await client.getLogs({
              address: [...address],
              event: single,
              args: args as never,
              fromBlock,
              toBlock,
              strict: true,
            });
      return logs.map((l) => ({
        address: l.address,
        blockNumber: l.blockNumber,
        blockHash: l.blockHash,
        txHash: l.transactionHash,
        logIndex: l.logIndex,
        eventName: l.eventName,
        args: l.args as Record<string, unknown>,
      }));
    },
    async treasuryInfo(address) {
      const code = await client.getCode({ address });
      if (code === undefined || code === '0x') return { kind: 'eoa' };
      try {
        const [version, threshold, owners] = await Promise.all([
          client.readContract({ address, abi: SAFE_ABI, functionName: 'VERSION' }),
          client.readContract({ address, abi: SAFE_ABI, functionName: 'getThreshold' }),
          client.readContract({ address, abi: SAFE_ABI, functionName: 'getOwners' }),
        ]);
        return { kind: 'safe', version, threshold: Number(threshold), owners: owners.length };
      } catch (err) {
        if (isNotThatContract(err)) return { kind: 'contract' };
        throw err;
      }
    },
    async tokenMetadata(address) {
      const [symbol, decimals] = await Promise.all([
        client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
        client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      return { symbol, decimals };
    },
  };
}
