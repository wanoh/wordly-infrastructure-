import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';
import { subscriptions } from './entitlements.ts';
import { purchaseOrders } from './payments.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const PERIOD_SOURCES = ['purchase', 'upgrade_conversion', 'admin_grant'] as const;

/**
 * Backend PRD §4.6: the paid stretches that make up a subscription, stacked end to start.
 * One period per (order, source): an upgrade writes a conversion period and a purchase
 * period for one order; a replayed fulfilment cannot add either twice.
 */
export const subscriptionPeriods = pgTable(
  'subscription_periods',
  {
    id: idColumn(),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'restrict' }),
    orderId: uuid('order_id').references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    days: integer('days').notNull(),
    source: text('source', { enum: PERIOD_SOURCES }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('subscription_periods_order_source_key').on(t.orderId, t.source),
    index('subscription_periods_subscription_idx').on(t.subscriptionId, t.startsAt),
    check('subscription_periods_source_check', sql.raw(`source in (${sqlList(PERIOD_SOURCES)})`)),
    check('subscription_periods_window_check', sql`${t.endsAt} > ${t.startsAt}`),
    check('subscription_periods_days_check', sql`${t.days} > 0`),
    check(
      'subscription_periods_order_check',
      sql`(${t.source} = 'admin_grant') = (${t.orderId} is null)`,
    ),
  ],
);

/** Backend PRD §4.6: what happened to a subscription, for support and audits. */
export const subscriptionEvents = pgTable(
  'subscription_events',
  {
    id: idColumn(),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'restrict' }),
    type: text('type').notNull(),
    data: jsonb('data').notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('subscription_events_subscription_idx').on(t.subscriptionId, t.createdAt)],
);
