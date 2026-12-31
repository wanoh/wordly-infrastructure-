import { and, eq, gt, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { AbiEvent, Address } from 'viem';
import { chainEvents, indexerCursors } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import type { IndexedLog, IndexerReader } from '../../infra/chain.ts';

/** One indexed log source: these events from these contracts (Backend PRD §13). */
export interface IndexerStream {
  /** Cursor key, e.g. `walletProof`. Never rename one: it would re-index from scratch. */
  name: string;
  address: readonly Address[];
  events: readonly AbiEvent[];
  /** Indexed-argument filter (with exactly one event), e.g. `{ to: treasury }`. */
  args?: Readonly<Record<string, unknown>>;
  /** First block when the stream has no cursor; unset → the confirmed head. */
  startBlock?: bigint | undefined;
}

export interface IndexerOptions {
  db: Database;
  reader: IndexerReader;
  chainId: number;
  streams: readonly IndexerStream[];
  /** Stay this many blocks behind the head (PAYMENT_CONFIRMATIONS). */
  confirmations: number;
  /** Most blocks per `getLogs` call (≤ 2 000). */
  blockRange: number;
  /** Blocks to rewind on a detected reorg (50). */
  reorgDepth: number;
}

export type StreamTick =
  | { stream: string; status: 'locked' }
  | { stream: string; status: 'rewound'; from: bigint; to: bigint; removed: number }
  | {
      stream: string;
      status: 'indexed' | 'idle';
      /** Range just indexed (`indexed` only). */
      fromBlock?: bigint;
      toBlock?: bigint;
      events: number;
      lastBlock: bigint;
      head: bigint;
      /** head − lastBlock: the lag metric (Backend PRD §14 alerts above 120). */
      lag: bigint;
      /** More confirmed blocks wait: tick again without sleeping. */
      behind: boolean;
    };

/** JSON-safe copy of decoded event args: bigints as decimal strings, hex lowercase. */
export function jsonArgs(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.startsWith('0x') ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map(jsonArgs);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonArgs(v)]));
  }
  return value;
}

/**
 * Polls each stream's logs into `chain_events` (Backend PRD §13).
 * - Ranges of ≤ `blockRange` blocks from the stream's cursor, never past head −
 *   `confirmations`. Each range's events and the cursor move commit together.
 * - Idempotent: a log is keyed by (chain, tx, log index); seeing it again updates it.
 * - Reorgs: the cursor keeps the hash of its last block. When the chain no longer has
 *   that block, events above `last − reorgDepth` are marked `removed`, the cursor moves
 *   back, and logs found again on the new chain are upserted back (`removed = false`).
 * - One indexer per stream: the cursor row is locked `FOR UPDATE SKIP LOCKED`, so a
 *   second instance skips a stream another one is working on.
 */
export class ChainIndexer {
  readonly #o: IndexerOptions;

  constructor(options: IndexerOptions) {
    if (options.blockRange < 1 || options.blockRange > 2000) {
      throw new RangeError('blockRange must be 1–2000');
    }
    this.#o = options;
  }

  get streams(): readonly IndexerStream[] {
    return this.#o.streams;
  }

  /** One step per stream: a reorg rewind, one range, or nothing new. */
  async tick(): Promise<StreamTick[]> {
    const head = await this.#o.reader.blockNumber();
    const results: StreamTick[] = [];
    for (const stream of this.#o.streams) results.push(await this.#tickStream(stream, head));
    return results;
  }

  async #tickStream(stream: IndexerStream, head: bigint): Promise<StreamTick> {
    const { db, reader, chainId } = this.#o;
    const safeHead = head - BigInt(this.#o.confirmations);
    const start = stream.startBlock ?? (safeHead > 0n ? safeHead : 0n);
    // A new cursor sits just before its first block (−1 when that is genesis).
    await db
      .insert(indexerCursors)
      .values({ chainId, stream: stream.name, lastBlock: start - 1n, headBlock: head })
      .onConflictDoNothing();

    return db.transaction(async (tx) => {
      const [cursor] = await tx
        .select()
        .from(indexerCursors)
        .where(and(eq(indexerCursors.chainId, chainId), eq(indexerCursors.stream, stream.name)))
        .for('update', { skipLocked: true });
      if (cursor === undefined) return { stream: stream.name, status: 'locked' as const };

      // Reorg check: is the last indexed block still on the canonical chain?
      if (cursor.lastBlockHash !== null && cursor.lastBlock >= 0n) {
        const current = await reader.blockHash(cursor.lastBlock);
        if (current.toLowerCase() !== cursor.lastBlockHash.toLowerCase()) {
          const target = cursor.lastBlock - BigInt(this.#o.reorgDepth);
          const to = target < -1n ? -1n : target;
          const removed = await tx
            .update(chainEvents)
            .set({ removed: true, updatedAt: sql`now()` })
            .where(
              and(
                eq(chainEvents.chainId, chainId),
                eq(chainEvents.stream, stream.name),
                gt(chainEvents.blockNumber, to),
                eq(chainEvents.removed, false),
              ),
            )
            .returning({ id: chainEvents.id });
          await tx
            .update(indexerCursors)
            .set({
              lastBlock: to,
              lastBlockHash: to >= 0n ? (await reader.blockHash(to)).toLowerCase() : null,
              headBlock: head,
              updatedAt: sql`now()`,
            })
            .where(
              and(eq(indexerCursors.chainId, chainId), eq(indexerCursors.stream, stream.name)),
            );
          return {
            stream: stream.name,
            status: 'rewound' as const,
            from: cursor.lastBlock,
            to,
            removed: removed.length,
          };
        }
      }

      const fromBlock = cursor.lastBlock + 1n;
      if (fromBlock > safeHead) {
        await tx
          .update(indexerCursors)
          .set({ headBlock: head, updatedAt: sql`now()` })
          .where(and(eq(indexerCursors.chainId, chainId), eq(indexerCursors.stream, stream.name)));
        return {
          stream: stream.name,
          status: 'idle' as const,
          events: 0,
          lastBlock: cursor.lastBlock,
          head,
          lag: head - cursor.lastBlock,
          behind: false,
        };
      }
      const last = fromBlock + BigInt(this.#o.blockRange) - 1n;
      const toBlock = last < safeHead ? last : safeHead;
      const logs = await reader.logs({
        address: stream.address,
        events: stream.events,
        ...(stream.args === undefined ? {} : { args: stream.args }),
        fromBlock,
        toBlock,
      });
      const toHash = (await reader.blockHash(toBlock)).toLowerCase();
      for (const log of logs) await this.#upsert(tx, stream.name, log);
      await tx
        .update(indexerCursors)
        .set({ lastBlock: toBlock, lastBlockHash: toHash, headBlock: head, updatedAt: sql`now()` })
        .where(and(eq(indexerCursors.chainId, chainId), eq(indexerCursors.stream, stream.name)));
      return {
        stream: stream.name,
        status: 'indexed' as const,
        fromBlock,
        toBlock,
        events: logs.length,
        lastBlock: toBlock,
        head,
        lag: head - toBlock,
        behind: toBlock < safeHead,
      };
    });
  }

  async #upsert(
    tx: Parameters<Parameters<Database['transaction']>[0]>[0],
    stream: string,
    log: IndexedLog,
  ): Promise<void> {
    const row = {
      chainId: this.#o.chainId,
      stream,
      address: log.address.toLowerCase(),
      blockNumber: log.blockNumber,
      blockHash: log.blockHash.toLowerCase(),
      txHash: log.txHash.toLowerCase(),
      logIndex: log.logIndex,
      eventName: log.eventName,
      args: jsonArgs(log.args),
    };
    await tx
      .insert(chainEvents)
      .values(row)
      .onConflictDoUpdate({
        target: [chainEvents.chainId, chainEvents.txHash, chainEvents.logIndex],
        set: {
          stream: row.stream,
          address: row.address,
          blockNumber: row.blockNumber,
          blockHash: row.blockHash,
          eventName: row.eventName,
          args: row.args,
          removed: false,
          updatedAt: sql`now()`,
        },
      });
  }
}

/**
 * Runs `tick` until stopped: straight away while a stream is behind, else every
 * `pollMs`; after an error, waits `pollMs` and retries (cursors make that safe).
 */
export function runIndexer(options: {
  indexer: Pick<ChainIndexer, 'tick'>;
  pollMs: number;
  lagAlertBlocks: number;
  logger: Logger;
}): { stop(): Promise<void> } {
  const { indexer, pollMs, lagAlertBlocks, logger } = options;
  const state = { stopped: false };
  // A call, so the loop re-reads it after each await (stop() flips it meanwhile).
  const stopping = () => state.stopped;
  let timer: NodeJS.Timeout | undefined;
  let wake: (() => void) | undefined;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, ms);
    });

  const loop = async () => {
    while (!stopping()) {
      let behind = false;
      try {
        for (const r of await indexer.tick()) {
          if (r.status === 'locked') continue;
          if (r.status === 'rewound') {
            logger.warn(
              { stream: r.stream, from: String(r.from), to: String(r.to), removed: r.removed },
              'indexer reorg: rewound',
            );
            behind = true;
            continue;
          }
          behind ||= r.behind;
          const fields = {
            stream: r.stream,
            lastBlock: String(r.lastBlock),
            head: String(r.head),
            lag: Number(r.lag),
            events: r.events,
          };
          if (r.lag > BigInt(lagAlertBlocks)) logger.warn(fields, 'indexer lag');
          else if (r.events > 0) logger.info(fields, 'indexer events');
          else logger.debug(fields, 'indexer tick');
        }
      } catch (err) {
        // Never log the RPC URL or the raw error: hosted RPC URLs often embed an API key.
        logger.warn(
          { errName: err instanceof Error ? err.name : 'unknown' },
          'indexer tick failed',
        );
        behind = false;
      }
      if (!stopping() && !behind) await sleep(pollMs);
    }
  };
  const done = loop();
  return {
    async stop() {
      state.stopped = true;
      clearTimeout(timer);
      wake?.();
      await done;
    },
  };
}
