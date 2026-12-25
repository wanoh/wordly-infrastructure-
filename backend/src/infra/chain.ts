import type { ChainId } from '@wordplay/schemas';
import {
  createPublicClient,
  erc20Abi,
  fallback,
  http,
  parseAbiItem,
  TransactionReceiptNotFoundError,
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

/** Read-only chain access the API needs (wallet proofs, payment tokens, payments). */
export interface ChainReader extends PaymentChainReader, TokenReader {}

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
    async tokenMetadata(address) {
      const [symbol, decimals] = await Promise.all([
        client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
        client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      return { symbol, decimals };
    },
  };
}
