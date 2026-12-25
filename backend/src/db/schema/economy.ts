import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  integer,
  jsonb,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const gems = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * Mirror `GEM_BUCKETS` / `GEM_TRANSACTION_TYPES` / `GEM_ACTOR_TYPES` in `@wordplay/schemas`
 * (drizzle-kit cannot load that ESM package); `test/db-schema.test.ts` asserts they match.
 */
export const DB_GEM_BUCKETS = ['purchased', 'earned', 'promo'] as const;
export const DB_GEM_TRANSACTION_TYPES = [
  'purchase_credit',
  'reward_credit',
  'promo_credit',
  'spend',
  'refund_reversal',
  'admin_adjustment',
] as const;
export const DB_GEM_ACTOR_TYPES = ['system', 'admin', 'player'] as const;
/** Mirror `REWARD_BUCKETS` / `REWARD_PERIODS` (asserted in `test/db-schema.test.ts`). */
export const DB_REWARD_BUCKETS = ['earned', 'promo'] as const;
export const DB_REWARD_PERIODS = ['day', 'week', 'lifetime'] as const;

/**
 * Balance projection (Backend PRD §4.4). Changed only by `economy/ledger.service.ts`, in the
 * same transaction as the ledger entries it sums; a commit-time trigger (migration 0010)
 * refuses any change that leaves it different from those sums.
 */
export const gemAccounts = pgTable(
  'gem_accounts',
  {
    playerId: uuid('player_id')
      .primaryKey()
      .references(() => players.id),
    purchased: gems('purchased')
      .notNull()
      .default(sql`0`),
    earned: gems('earned')
      .notNull()
      .default(sql`0`),
    promo: gems('promo')
      .notNull()
      .default(sql`0`),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('gem_accounts_purchased_check', sql`${t.purchased} >= 0`),
    check('gem_accounts_earned_check', sql`${t.earned} >= 0`),
    check('gem_accounts_promo_check', sql`${t.promo} >= 0`),
  ],
);

/**
 * One posting (Backend PRD §4.4). Immutable: a trigger refuses UPDATE, DELETE and TRUNCATE;
 * corrections are new postings (`reverses_id`). `total` equals the sum of its entries
 * (checked at commit). `request_hash` lets a replayed idempotency key prove it is the same
 * request.
 */
export const gemTransactions = pgTable(
  'gem_transactions',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    type: text('type', { enum: DB_GEM_TRANSACTION_TYPES }).notNull(),
    total: gems('total').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    requestHash: text('request_hash').notNull(),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    reversesId: uuid('reverses_id').references((): AnyPgColumn => gemTransactions.id),
    actorType: text('actor_type', { enum: DB_GEM_ACTOR_TYPES }).notNull(),
    actorId: text('actor_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    // Entries point at (id, player_id) so an entry can never belong to another player.
    unique('gem_transactions_id_player_key').on(t.id, t.playerId),
    index('gem_transactions_player_created_idx').on(t.playerId, t.createdAt),
    index('gem_transactions_reference_idx').on(t.referenceType, t.referenceId),
    check('gem_transactions_type_check', sql.raw(`type in (${sqlList(DB_GEM_TRANSACTION_TYPES)})`)),
    check(
      'gem_transactions_actor_type_check',
      sql.raw(`actor_type in (${sqlList(DB_GEM_ACTOR_TYPES)})`),
    ),
    // Admins and players are named; the system is not.
    check(
      'gem_transactions_actor_check',
      sql`(${t.actorType} = 'system') = (${t.actorId} is null)`,
    ),
    check(
      'gem_transactions_reference_check',
      sql`(${t.referenceType} is null) = (${t.referenceId} is null)`,
    ),
    check('gem_transactions_key_check', sql`length(${t.idempotencyKey}) between 1 and 200`),
    // Credits add, spends and reversals take away, adjustments do either; never zero.
    check(
      'gem_transactions_total_check',
      sql`case
        when ${t.type} in ('purchase_credit', 'reward_credit', 'promo_credit') then ${t.total} > 0
        when ${t.type} in ('spend', 'refund_reversal') then ${t.total} < 0
        else ${t.total} <> 0
      end`,
    ),
    check(
      'gem_transactions_reverses_check',
      sql`${t.type} <> 'refund_reversal' or ${t.reversesId} is not null`,
    ),
  ],
);

/** One bucket's share of a posting (Backend PRD §4.4). Immutable, like its transaction. */
export const gemLedgerEntries = pgTable(
  'gem_ledger_entries',
  {
    id: idColumn(),
    transactionId: uuid('transaction_id').notNull(),
    playerId: uuid('player_id').notNull(),
    bucket: text('bucket', { enum: DB_GEM_BUCKETS }).notNull(),
    amount: gems('amount').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'gem_ledger_entries_transaction_fk',
      columns: [t.transactionId, t.playerId],
      foreignColumns: [gemTransactions.id, gemTransactions.playerId],
    }),
    unique('gem_ledger_entries_transaction_bucket_key').on(t.transactionId, t.bucket),
    index('gem_ledger_entries_player_bucket_idx').on(t.playerId, t.bucket),
    check('gem_ledger_entries_bucket_check', sql.raw(`bucket in (${sqlList(DB_GEM_BUCKETS)})`)),
    check('gem_ledger_entries_amount_check', sql`${t.amount} <> 0`),
  ],
);

/**
 * Earn rules (Backend PRD §4.4, §9; General PRD §9 "all earn rules have per-period caps").
 * Amounts, caps and conditions are data (`seed:rewards`, later the admin app); what each
 * `conditions.trigger` means is code (`economy/reward-rules.ts`).
 */
export const rewardRules = pgTable(
  'reward_rules',
  {
    id: idColumn(),
    key: text('key').notNull().unique(),
    gems: gems('gems').notNull(),
    bucket: text('bucket', { enum: DB_REWARD_BUCKETS }).notNull(),
    period: text('period', { enum: DB_REWARD_PERIODS }).notNull(),
    capPerPeriod: integer('cap_per_period').notNull(),
    conditions: jsonb('conditions').$type<Record<string, unknown>>().notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('reward_rules_gems_check', sql`${t.gems} > 0 and ${t.gems} <= 1000000`),
    check('reward_rules_bucket_check', sql.raw(`bucket in (${sqlList(DB_REWARD_BUCKETS)})`)),
    check('reward_rules_period_check', sql.raw(`period in (${sqlList(DB_REWARD_PERIODS)})`)),
    check('reward_rules_cap_check', sql`${t.capPerPeriod} between 1 and 100`),
    check('reward_rules_key_check', sql.raw(`key ~ '^[a-z][a-z0-9_]{1,63}$'`)),
  ],
);

/**
 * One granted reward. `period_key` is the period plus a slot (`2026-12-25#1`), so the
 * unique index enforces `cap_per_period` even under concurrency; the source index makes a
 * session or match pay a rule at most once. Append-only, like the ledger it points at.
 */
export const rewardClaims = pgTable(
  'reward_claims',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => rewardRules.id),
    periodKey: text('period_key').notNull(),
    transactionId: uuid('transaction_id')
      .notNull()
      .unique()
      .references(() => gemTransactions.id),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('reward_claims_player_rule_period_key').on(t.playerId, t.ruleId, t.periodKey),
    uniqueIndex('reward_claims_player_rule_source_key').on(
      t.playerId,
      t.ruleId,
      t.sourceType,
      t.sourceId,
    ),
    index('reward_claims_source_idx').on(t.sourceType, t.sourceId),
  ],
);
