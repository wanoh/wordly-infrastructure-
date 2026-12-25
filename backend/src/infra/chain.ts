import type { ChainId } from '@wordplay/schemas';
import {
  createPublicClient,
  erc20Abi,
  http,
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

/** Read-only chain access the API needs (wallet proofs, payment tokens). */
export interface ChainReader extends ReceiptReader, TokenReader {}

const CHAINS = { 42220: celo, 11142220: celoSepolia } as const;

/** viem public client over the configured RPC (CLAUDE.md rule 3: viem only). */
export function createChainReader(options: { chainId: ChainId; rpcUrl: string }): ChainReader {
  // Celo's chain definition carries its own formatters, so the client type is inferred.
  const client = createPublicClient({
    chain: CHAINS[options.chainId],
    transport: http(options.rpcUrl, { timeout: 5_000, retryCount: 1 }),
  });
  return {
    async receipt(txHash) {
      try {
        const r = await client.getTransactionReceipt({ hash: txHash });
        return {
          status: r.status,
          to: r.to,
          blockNumber: r.blockNumber,
          logs: r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data })),
        };
      } catch (err) {
        if (err instanceof TransactionReceiptNotFoundError) return null;
        throw err;
      }
    },
    blockNumber: () => client.getBlockNumber(),
    async tokenMetadata(address) {
      const [symbol, decimals] = await Promise.all([
        client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
        client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      return { symbol, decimals };
    },
  };
}
