import { and, eq } from 'drizzle-orm';
import { parseAbiItem, type Address, type Hex } from 'viem';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { chainEvents, indexerCursors } from '../../src/db/schema/index.ts';
import { createChainReader, type IndexedLog, type IndexerReader } from '../../src/infra/chain.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { ChainIndexer, type IndexerStream } from '../../src/modules/blockchain/indexer.ts';
import { startLocalChain, type LocalChain } from '../helpers/local-chain.ts';

/**
 * M7-2: the indexer (Backend PRD §13) against Postgres. A scripted chain checks ranges,
 * confirmations, idempotency, reorg rewinds and the per-stream lock exactly; a local
 * Hardhat node checks the real `getLogs` path, including a reorg made with
 * `evm_snapshot`/`evm_revert`. Each test uses its own chain id, so the shared database
 * needs no cleanup.
 */
const { pool, db } = createDatabase(inject('databaseUrl'));
afterAll(async () => {
  await pool.end();
});

let nextChainId = 900_000 + Math.floor(Math.random() * 50_000) * 10;
const freshChainId = () => (nextChainId += 1);

const PROVED = parseAbiItem('event Proved(address indexed account, bytes32 indexed challenge)');
const CONTRACT = '0x00000000000000000000000000000000000000aa' as Address;
const hex64 = (n: bigint | number): Hex => `0x${BigInt(n).toString(16).padStart(64, '0')}`;

/** A chain whose block hashes depend on the fork id, with logs placed at chosen blocks. */
class ScriptedChain implements IndexerReader {
  head = 0n;
  fork = 1;
  logsAt: { block: bigint; tx: number; account: Address }[] = [];
  calls: { from: bigint; to: bigint }[] = [];

  blockNumber(): Promise<bigint> {
    return Promise.resolve(this.head);
  }
  blockHash(n: bigint): Promise<Hex> {
    return Promise.resolve(hex64(BigInt(this.fork) * 1_000_000_000n + n));
  }
  async logs(input: { fromBlock: bigint; toBlock: bigint }): Promise<IndexedLog[]> {
    this.calls.push({ from: input.fromBlock, to: input.toBlock });
    const inRange = this.logsAt.filter(
      (l) => l.block >= input.fromBlock && l.block <= input.toBlock,
    );
    return Promise.all(
      inRange.map(async (l) => ({
        address: CONTRACT,
        blockNumber: l.block,
        blockHash: await this.blockHash(l.block),
        txHash: hex64(l.tx),
        logIndex: 0,
        eventName: 'Proved',
        args: { account: l.account, challenge: hex64(l.tx + 7) },
      })),
    );
  }
}

const stream = (startBlock?: bigint): IndexerStream => ({
  name: 'walletProof',
  address: [CONTRACT],
  events: [PROVED],
  startBlock,
});

function setup(options: { blockRange?: number; startBlock?: bigint } = {}) {
  const chainId = freshChainId();
  const chain = new ScriptedChain();
  const indexer = new ChainIndexer({
    db,
    reader: chain,
    chainId,
    streams: [stream(options.startBlock)],
    confirmations: 3,
    blockRange: options.blockRange ?? 2000,
    reorgDepth: 50,
  });
  const events = () =>
    db
      .select()
      .from(chainEvents)
      .where(eq(chainEvents.chainId, chainId))
      .orderBy(chainEvents.blockNumber);
  const cursor = async () => {
    const [row] = await db
      .select()
      .from(indexerCursors)
      .where(and(eq(indexerCursors.chainId, chainId), eq(indexerCursors.stream, 'walletProof')));
    return row;
  };
  return { chainId, chain, indexer, events, cursor };
}

const ALICE = '0x00000000000000000000000000000000000A11CE' as Address;

describe('ChainIndexer (scripted chain)', () => {
  it('indexes in bounded ranges from the start block and stays behind the head', async () => {
    const { chain, indexer, events, cursor } = setup({ blockRange: 100, startBlock: 10n });
    chain.head = 263n; // confirmed head 260
    chain.logsAt = [
      { block: 10n, tx: 1, account: ALICE },
      { block: 150n, tx: 2, account: ALICE },
      { block: 261n, tx: 3, account: ALICE }, // not yet confirmed
    ];

    const first = await indexer.tick();
    expect(first[0]).toMatchObject({ status: 'indexed', fromBlock: 10n, toBlock: 109n, events: 1 });
    expect(first[0]).toMatchObject({ behind: true, lag: 154n });
    await indexer.tick();
    const third = await indexer.tick();
    expect(third[0]).toMatchObject({ fromBlock: 210n, toBlock: 260n, behind: false, lag: 3n });
    expect(chain.calls.map((c) => [c.from, c.to])).toEqual([
      [10n, 109n],
      [110n, 209n],
      [210n, 260n],
    ]);
    expect((await indexer.tick())[0]).toMatchObject({ status: 'idle', lag: 3n });

    const rows = await events();
    expect(rows.map((r) => r.blockNumber)).toEqual([10n, 150n]);
    expect(rows[0]).toMatchObject({
      stream: 'walletProof',
      address: CONTRACT,
      eventName: 'Proved',
      removed: false,
      args: { account: ALICE.toLowerCase(), challenge: hex64(8) },
    });
    expect(await cursor()).toMatchObject({
      lastBlock: 260n,
      lastBlockHash: await chain.blockHash(260n),
      headBlock: 263n,
    });

    // Head moves: the next tick picks up the newly confirmed log.
    chain.head = 270n;
    expect((await indexer.tick())[0]).toMatchObject({ fromBlock: 261n, toBlock: 267n, events: 1 });
    expect(await events()).toHaveLength(3);
  });

  it('starts a stream without a start block at the confirmed head', async () => {
    const { chain, indexer, cursor } = setup();
    chain.head = 5_000n;
    expect((await indexer.tick())[0]).toMatchObject({ fromBlock: 4_997n, toBlock: 4_997n });
    expect((await cursor())?.lastBlock).toBe(4_997n);
  });

  it('upserts idempotently: re-indexing the same range adds nothing', async () => {
    const { chainId, chain, indexer, events } = setup({ startBlock: 1n });
    chain.head = 50n;
    chain.logsAt = [{ block: 20n, tx: 9, account: ALICE }];
    await indexer.tick();
    await db
      .update(indexerCursors)
      .set({ lastBlock: 0n, lastBlockHash: null })
      .where(eq(indexerCursors.chainId, chainId));
    expect((await indexer.tick())[0]).toMatchObject({ fromBlock: 1n, events: 1 });
    expect(await events()).toHaveLength(1);
  });

  it('on a reorg rewinds 50 blocks, marks orphaned logs removed and restores re-mined ones', async () => {
    const { chain, indexer, events, cursor } = setup({ startBlock: 1n });
    chain.head = 203n; // confirmed 200
    chain.logsAt = [
      { block: 100n, tx: 1, account: ALICE }, // below the rewind: untouched
      { block: 170n, tx: 2, account: ALICE }, // orphaned by the reorg
      { block: 190n, tx: 3, account: ALICE }, // re-mined at another height
    ];
    await indexer.tick();
    expect(await events()).toHaveLength(3);

    // New fork: every hash changes; tx 2 is gone, tx 3 lands in block 195.
    chain.fork = 2;
    chain.logsAt = [
      { block: 100n, tx: 1, account: ALICE },
      { block: 195n, tx: 3, account: ALICE },
    ];
    expect((await indexer.tick())[0]).toEqual({
      stream: 'walletProof',
      status: 'rewound',
      from: 200n,
      to: 150n,
      removed: 2,
    });
    expect(await cursor()).toMatchObject({
      lastBlock: 150n,
      lastBlockHash: await chain.blockHash(150n),
    });
    expect((await indexer.tick())[0]).toMatchObject({ fromBlock: 151n, toBlock: 200n, events: 1 });

    const byTx = Object.fromEntries((await events()).map((r) => [r.txHash, r]));
    expect(byTx[hex64(1)]).toMatchObject({ removed: false, blockNumber: 100n });
    expect(byTx[hex64(2)]).toMatchObject({ removed: true, blockNumber: 170n });
    expect(byTx[hex64(3)]).toMatchObject({
      removed: false,
      blockNumber: 195n,
      blockHash: await chain.blockHash(195n),
    });
  });

  it('skips a stream whose cursor another indexer holds', async () => {
    const { chainId, chain, indexer } = setup({ startBlock: 1n });
    chain.head = 20n;
    await indexer.tick();
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(
        'select 1 from indexer_cursors where chain_id = $1 and stream = $2 for update',
        [chainId, 'walletProof'],
      );
      chain.head = 40n;
      expect((await indexer.tick())[0]).toEqual({ stream: 'walletProof', status: 'locked' });
      await client.query('rollback');
    } finally {
      client.release();
    }
    expect((await indexer.tick())[0]).toMatchObject({ status: 'indexed', toBlock: 37n });
  });

  it('rolls back the range when a read fails, so nothing is half-written', async () => {
    const { chain, indexer, events, cursor } = setup({ startBlock: 1n });
    chain.head = 30n;
    chain.logsAt = [{ block: 5n, tx: 4, account: ALICE }];
    const original = chain.blockHash.bind(chain);
    chain.blockHash = () => Promise.reject(new Error('rpc down'));
    await expect(indexer.tick()).rejects.toThrow('rpc down');
    expect(await events()).toHaveLength(0);
    expect((await cursor())?.lastBlockHash).toBeNull();
    chain.blockHash = original;
    expect((await indexer.tick())[0]).toMatchObject({ events: 1 });
  });
});

describe('ChainIndexer (local Hardhat node)', () => {
  let local: LocalChain;
  const TRANSFER = parseAbiItem(
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  );

  beforeAll(async () => {
    local = await startLocalChain();
  }, 180_000);
  afterAll(async () => {
    await local.stop();
  });

  it('indexes treasury transfers through viem and survives a real reorg', async () => {
    const chainId = freshChainId();
    const [, payer, treasury, other] = local.accounts;
    if (payer === undefined || treasury === undefined || other === undefined) {
      throw new Error('need accounts');
    }
    const reader = createChainReader({ chainId: 11142220, rpcUrl: local.url });
    const token = await local.deployToken('USDC', 6);
    await local.mint(token, payer, 1_000_000n);
    const start = (await reader.blockNumber()) + 1n;
    const indexer = new ChainIndexer({
      db,
      reader,
      chainId,
      streams: [
        {
          name: 'treasuryTransfers',
          address: [token],
          events: [TRANSFER],
          args: { to: treasury },
          startBlock: start,
        },
      ],
      confirmations: 2,
      blockRange: 2000,
      reorgDepth: 50,
    });
    const rows = () =>
      db
        .select()
        .from(chainEvents)
        .where(eq(chainEvents.chainId, chainId))
        .orderBy(chainEvents.blockNumber);

    const kept = await local.transfer(token, payer, treasury, 250_000n);
    await local.transfer(token, payer, other, 1n); // not to the treasury: filtered out
    const snapshot = await local.snapshot();
    const orphan = await local.transfer(token, payer, treasury, 99n);
    await local.mine(3);
    await indexer.tick();
    expect((await rows()).map((r) => [r.txHash, r.removed])).toEqual([
      [kept, false],
      [orphan, false],
    ]);
    expect((await rows())[0]).toMatchObject({
      eventName: 'Transfer',
      address: token,
      args: { from: payer, to: treasury, value: '250000' },
    });

    // Reorg: drop the orphan's block and everything after, then grow a different chain.
    await local.revert(snapshot);
    await local.mine(6);
    expect((await indexer.tick())[0]).toMatchObject({ status: 'rewound' });
    await indexer.tick();
    expect((await rows()).map((r) => [r.txHash, r.removed])).toEqual([
      [kept, false],
      [orphan, true],
    ]);
  }, 120_000);
});
