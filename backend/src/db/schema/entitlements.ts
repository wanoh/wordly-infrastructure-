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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Mirrors `FEATURE_KEYS` in `@wordplay/schemas` (drizzle-kit cannot load that ESM package);
 * `test/db-schema.test.ts` asserts the two lists are equal.
 */
export const DB_FEATURE_KEYS = [
  'practice.daily_limit',
  'rooms.create_daily_limit',
  'stats.level',
  'formats.allowed',
  'history.days',
  'cosmetics.collections',
  'rooms.customization',
] as const;

export const PLAN_IDS = ['explorer', 'plus', 'champion'] as const;
export const SUBSCRIPTION_STATUSES = [
  'pending',
  'active',
  'grace',
  'expired',
  'cancelled',
  'refunded',
] as const;

/** Backend PRD §4.6. Explorer is implicit: no subscription row, features from its version. */
export const subscriptionPlans = pgTable(
  'subscription_plans',
  {
    id: text('id', { enum: PLAN_IDS }).primaryKey(),
    name: text('name').notNull(),
    rank: integer('rank').notNull(),
  },
  (t) => [
    uniqueIndex('subscription_plans_rank_key').on(t.rank),
    check('subscription_plans_id_check', sql.raw(`id in (${sqlList(PLAN_IDS)})`)),
  ],
);

/**
 * Immutable once published: a pass keeps its version's features for its whole term.
 * Price columns are nullable: Explorer and the unpriced v1 passes have none (D-04 prices
 * arrived as v2 versions, M6-5).
 */
export const planVersions = pgTable(
  'plan_versions',
  {
    id: idColumn(),
    planId: text('plan_id', { enum: PLAN_IDS })
      .notNull()
      .references(() => subscriptionPlans.id),
    version: text('version').notNull(),
    priceMinor: bigint('price_minor', { mode: 'bigint' }),
    currency: text('currency'),
    periodDays: integer('period_days'),
    activeFrom: ts('active_from').notNull(),
    activeTo: ts('active_to'),
  },
  (t) => [
    uniqueIndex('plan_versions_version_key').on(t.planId, t.version),
    index('plan_versions_active_idx').on(t.planId, t.activeFrom),
    check('plan_versions_price_check', sql`${t.priceMinor} is null or ${t.priceMinor} > 0`),
    check(
      'plan_versions_price_currency_check',
      sql`(${t.priceMinor} is null) = (${t.currency} is null)`,
    ),
    check('plan_versions_period_check', sql`${t.periodDays} is null or ${t.periodDays} > 0`),
    check(
      'plan_versions_window_check',
      sql`${t.activeTo} is null or ${t.activeTo} > ${t.activeFrom}`,
    ),
  ],
);

export const planFeatures = pgTable(
  'plan_features',
  {
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id),
    featureKey: text('feature_key').notNull(),
    value: jsonb('value').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.planVersionId, t.featureKey] }),
    check('plan_features_key_check', sql.raw(`feature_key in (${sqlList(DB_FEATURE_KEYS)})`)),
  ],
);

/**
 * One row per plan version's contiguous coverage (M6-1); one live (active or grace) per
 * player. Written by `SubscriptionService` (purchases, M6-1) and its lifecycle job (M6-2).
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    planVersionId: uuid('plan_version_id')
      .notNull()
      .references(() => planVersions.id),
    status: text('status', { enum: SUBSCRIPTION_STATUSES }).notNull(),
    periodStart: ts('period_start').notNull(),
    periodEnd: ts('period_end').notNull(),
    graceUntil: ts('grace_until'),
    remindersEnabled: boolean('reminders_enabled').notNull().default(true),
    /**
     * In-app renewal reminder (General PRD §12: no push, no email): the period end the
     * lifecycle job flagged at T-`SUBSCRIPTION_REMINDER_DAYS`. A renewal moves the end, so
     * the flag no longer matches and the banner goes until the new end is flagged.
     */
    reminderPeriodEnd: ts('reminder_period_end'),
    remindedAt: ts('reminded_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('subscriptions_live_key')
      .on(t.playerId)
      .where(sql`${t.status} in ('active', 'grace')`),
    check('subscriptions_status_check', sql.raw(`status in (${sqlList(SUBSCRIPTION_STATUSES)})`)),
    check('subscriptions_period_check', sql`${t.periodEnd} > ${t.periodStart}`),
    check(
      'subscriptions_grace_check',
      sql`${t.graceUntil} is null or ${t.graceUntil} >= ${t.periodEnd}`,
    ),
  ],
);

/**
 * Per-period counters for limited features (Backend PRD §4.6), e.g. practice sessions per
 * puzzle date. Incremented atomically with a conditional upsert (`consumeLimit`).
 */
export const usageCounters = pgTable(
  'usage_counters',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    featureKey: text('feature_key').notNull(),
    periodKey: text('period_key').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.playerId, t.featureKey, t.periodKey] }),
    check('usage_counters_count_check', sql`${t.count} >= 0`),
  ],
);
