import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { citext, idColumn, sqlList } from './columns.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Decoded contract logs written by the indexer (Backend PRD §4.7, §13). One row per log;
 * a reorg flips `removed` instead of deleting, and a log seen again on the new chain is
 * upserted back (`removed = false`, new block). `args` holds JSON-safe values: integers as
 * decimal strings, hex lowercase. `stream` (not in the PRD table) scopes reorg rewinds.
 */
export const chainEvents = pgTable(
  'chain_events',
  {
    id: idColumn(),
    chainId: integer('chain_id').notNull(),
    stream: text('stream').notNull(),
    address: citext('address').notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockHash: citext('block_hash').notNull(),
    txHash: citext('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    eventName: text('event_name').notNull(),
    args: jsonb('args').notNull(),
    removed: boolean('removed').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('chain_events_log_key').on(t.chainId, t.txHash, t.logIndex),
    index('chain_events_stream_block_idx').on(t.chainId, t.stream, t.blockNumber),
    index('chain_events_event_idx').on(t.chainId, t.eventName, t.blockNumber),
    check('chain_events_tx_hash_format', sql`${t.txHash}::text ~ '^0x[0-9a-f]{64}$'`),
    check('chain_events_block_hash_format', sql`${t.blockHash}::text ~ '^0x[0-9a-f]{64}$'`),
    check('chain_events_address_format', sql`${t.address}::text ~ '^0x[0-9a-f]{40}$'`),
  ],
);

/**
 * Per-stream progress (Backend PRD §4.7). `last_block` is the last block fully indexed;
 * `last_block_hash` is its hash when indexed (reorg detection, not in the PRD table);
 * `head_block` is the chain head seen then, so lag = head_block − last_block.
 */
export const indexerCursors = pgTable(
  'indexer_cursors',
  {
    chainId: integer('chain_id').notNull(),
    stream: text('stream').notNull(),
    lastBlock: bigint('last_block', { mode: 'bigint' }).notNull(),
    lastBlockHash: citext('last_block_hash'),
    headBlock: bigint('head_block', { mode: 'bigint' }),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chainId, t.stream] })],
);

export const CHAIN_TX_STATUSES = ['pending', 'mined', 'confirmed', 'failed', 'replaced'] as const;
export const CHAIN_TX_PURPOSES = ['attest_batch'] as const;
const wei = (name: string) => numeric(name, { precision: 78, scale: 0, mode: 'bigint' });

/**
 * Every transaction the relayer signs (Backend PRD §4.7, §13). One row per broadcast: a
 * fee bump is a new row with the same nonce, and the losers become `replaced` once one of
 * them is mined. Beyond the PRD columns: the fee caps used (`max_cost_wei` = gas limit ×
 * max fee, reserved against the daily budget), the actual `fee_wei` once mined, and the
 * block. `payload` holds what was sent (e.g. claim ids), never personal data.
 */
export const chainTransactions = pgTable(
  'chain_transactions',
  {
    id: idColumn(),
    chainId: integer('chain_id').notNull(),
    purpose: text('purpose', { enum: CHAIN_TX_PURPOSES }).notNull(),
    fromAddress: citext('from_address').notNull(),
    toAddress: citext('to_address').notNull(),
    nonce: integer('nonce').notNull(),
    txHash: citext('tx_hash').notNull(),
    status: text('status', { enum: CHAIN_TX_STATUSES }).notNull().default('pending'),
    payload: jsonb('payload').notNull().default({}),
    gasLimit: wei('gas_limit').notNull(),
    maxFeePerGas: wei('max_fee_per_gas').notNull(),
    maxPriorityFeePerGas: wei('max_priority_fee_per_gas').notNull(),
    maxCostWei: wei('max_cost_wei').notNull(),
    feeWei: wei('fee_wei'),
    blockNumber: bigint('block_number', { mode: 'bigint' }),
    /** Broadcasts of this nonce so far (1 for the first, +1 per fee bump). */
    attempts: integer('attempts').notNull().default(1),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('chain_transactions_tx_key').on(t.chainId, t.txHash),
    index('chain_transactions_nonce_idx').on(t.chainId, t.fromAddress, t.nonce),
    index('chain_transactions_open_idx')
      .on(t.chainId, t.status, t.createdAt)
      .where(sql`${t.status} in ('pending', 'mined')`),
    index('chain_transactions_created_idx').on(t.chainId, t.fromAddress, t.createdAt),
    check('chain_transactions_status_check', sql.raw(`status in (${sqlList(CHAIN_TX_STATUSES)})`)),
    check(
      'chain_transactions_purpose_check',
      sql.raw(`purpose in (${sqlList(CHAIN_TX_PURPOSES)})`),
    ),
    check('chain_transactions_tx_hash_format', sql`${t.txHash}::text ~ '^0x[0-9a-f]{64}$'`),
    check('chain_transactions_nonce_check', sql`${t.nonce} >= 0`),
  ],
);
