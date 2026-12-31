import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { citext, idColumn } from './columns.ts';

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
