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
  uuid,
} from 'drizzle-orm/pg-core';
import { citext, idColumn, sqlList } from './columns.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Mirror `PURCHASE_KINDS` / `PURCHASE_STATUSES` / `PAYMENT_CHANNELS` (db-schema test). */
export const DB_PURCHASE_KINDS = ['gem_pack', 'subscription'] as const;
export const DB_PURCHASE_STATUSES = [
  'created',
  'submitted',
  'confirming',
  'paid',
  'fulfilled',
  'failed',
  'expired',
  'review',
  'refunded',
] as const;
export const DB_PAYMENT_CHANNELS = ['minipay', 'web'] as const;
export const DB_PAYMENT_RAILS = ['erc20', 'psp'] as const;

/** Gem packs sold for stablecoins (Backend PRD §4.5). Prices in US cents. */
export const gemProducts = pgTable(
  'gem_products',
  {
    id: idColumn(),
    sku: text('sku').notNull().unique(),
    gems: bigint('gems', { mode: 'bigint' }).notNull(),
    bonusGems: bigint('bonus_gems', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull().default('USD'),
    active: boolean('active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('gem_products_gems_positive', sql`${t.gems} > 0 AND ${t.bonusGems} >= 0`),
    check('gem_products_price_positive', sql`${t.priceMinor} > 0`),
    check('gem_products_currency_usd', sql`${t.currency} = 'USD'`),
  ],
);

/**
 * One quoted payment (Backend PRD §4.5). Token, decimals, amount, treasury and payer are
 * snapshotted at quote time, so a later config change never alters what an order expects.
 */
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: DB_PURCHASE_KINDS }).notNull(),
    /** `gem_products.id` or (M6) `plan_versions.id`. */
    productRef: uuid('product_ref').notNull(),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull().default('USD'),
    /** Gems credited on fulfilment (gem packs), snapshotted from the product. */
    gems: bigint('gems', { mode: 'bigint' }),
    channel: text('channel', { enum: DB_PAYMENT_CHANNELS }).notNull(),
    rail: text('rail', { enum: DB_PAYMENT_RAILS }).notNull(),
    chainId: integer('chain_id'),
    tokenAddress: citext('token_address'),
    tokenSymbol: text('token_symbol'),
    tokenDecimals: integer('token_decimals'),
    amountUnits: numeric('amount_units', { precision: 78, scale: 0, mode: 'bigint' }),
    treasuryAddress: citext('treasury_address'),
    payerAddress: citext('payer_address'),
    status: text('status', { enum: DB_PURCHASE_STATUSES }).notNull().default('created'),
    txHash: citext('tx_hash').unique(),
    pspRef: text('psp_ref').unique(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    submittedAt: ts('submitted_at'),
    paidAt: ts('paid_at'),
    fulfilledAt: ts('fulfilled_at'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('purchase_orders_player_idempotency_key').on(t.playerId, t.idempotencyKey),
    index('purchase_orders_player_created_idx').on(t.playerId, t.createdAt),
    index('purchase_orders_status_expires_idx').on(t.status, t.expiresAt),
    check('purchase_orders_kind', sql.raw(`kind IN (${sqlList(DB_PURCHASE_KINDS)})`)),
    check('purchase_orders_status', sql.raw(`status IN (${sqlList(DB_PURCHASE_STATUSES)})`)),
    check('purchase_orders_channel', sql.raw(`channel IN (${sqlList(DB_PAYMENT_CHANNELS)})`)),
    check('purchase_orders_rail', sql.raw(`rail IN (${sqlList(DB_PAYMENT_RAILS)})`)),
    check('purchase_orders_price_positive', sql`${t.priceMinor} > 0`),
    check('purchase_orders_currency_usd', sql`${t.currency} = 'USD'`),
    check(
      'purchase_orders_gem_pack_gems',
      sql`(${t.kind} = 'gem_pack') = (${t.gems} IS NOT NULL AND ${t.gems} > 0)`,
    ),
    check(
      'purchase_orders_erc20_quote',
      sql`${t.rail} <> 'erc20' OR (${t.chainId} IS NOT NULL AND ${t.tokenAddress} IS NOT NULL
        AND ${t.tokenSymbol} IS NOT NULL AND ${t.tokenDecimals} >= 2
        AND ${t.amountUnits} > 0 AND ${t.treasuryAddress} IS NOT NULL
        AND ${t.payerAddress} IS NOT NULL)`,
    ),
    check(
      'purchase_orders_address_format',
      sql`(${t.tokenAddress} IS NULL OR ${t.tokenAddress}::text ~ '^0x[0-9a-f]{40}$')
        AND (${t.treasuryAddress} IS NULL OR ${t.treasuryAddress}::text ~ '^0x[0-9a-f]{40}$')
        AND (${t.payerAddress} IS NULL OR ${t.payerAddress}::text ~ '^0x[0-9a-f]{40}$')`,
    ),
    check(
      'purchase_orders_tx_hash_format',
      sql`${t.txHash} IS NULL OR ${t.txHash}::text ~ '^0x[0-9a-f]{64}$'`,
    ),
  ],
);

/** Audit trail of an order's life (created, submitted, verification results, …). */
export const purchaseEvents = pgTable(
  'purchase_events',
  {
    id: idColumn(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    type: text('type').notNull(),
    data: jsonb('data').notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('purchase_events_order_idx').on(t.orderId, t.createdAt)],
);

/** One on-chain transfer pays at most one order (Backend PRD §4.5, §10). */
export const usedPaymentTxs = pgTable(
  'used_payment_txs',
  {
    chainId: integer('chain_id').notNull(),
    txHash: citext('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.txHash, t.logIndex] }),
    index('used_payment_txs_order_idx').on(t.orderId),
  ],
);

/** Last block the reconciliation job has scanned, per chain (Backend PRD §10). */
export const paymentScanCursors = pgTable('payment_scan_cursors', {
  chainId: integer('chain_id').primaryKey(),
  lastBlock: bigint('last_block', { mode: 'bigint' }).notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const DB_UNMATCHED_REASONS = ['no_order', 'ambiguous'] as const;
export const DB_UNMATCHED_STATUSES = ['open', 'resolved'] as const;

/**
 * Support's review queue for transfers to the treasury that no order claims (or that fit
 * several). Money is never lost: support refunds or attaches it.
 */
export const unmatchedPayments = pgTable(
  'unmatched_payments',
  {
    id: idColumn(),
    chainId: integer('chain_id').notNull(),
    txHash: citext('tx_hash').notNull(),
    logIndex: integer('log_index').notNull(),
    tokenAddress: citext('token_address').notNull(),
    fromAddress: citext('from_address').notNull(),
    valueUnits: numeric('value_units', { precision: 78, scale: 0, mode: 'bigint' }).notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    blockTime: ts('block_time').notNull(),
    reason: text('reason', { enum: DB_UNMATCHED_REASONS }).notNull(),
    candidateOrderIds: jsonb('candidate_order_ids').$type<string[]>().notNull().default([]),
    status: text('status', { enum: DB_UNMATCHED_STATUSES }).notNull().default('open'),
    createdAt: ts('created_at').notNull().defaultNow(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    unique('unmatched_payments_transfer_key').on(t.chainId, t.txHash, t.logIndex),
    index('unmatched_payments_status_idx').on(t.status, t.createdAt),
    check('unmatched_payments_reason', sql.raw(`reason IN (${sqlList(DB_UNMATCHED_REASONS)})`)),
    check('unmatched_payments_status', sql.raw(`status IN (${sqlList(DB_UNMATCHED_STATUSES)})`)),
  ],
);
