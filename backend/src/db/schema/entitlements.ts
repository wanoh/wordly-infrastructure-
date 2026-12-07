import { sql } from 'drizzle-orm';
import { check, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { players } from './identity.ts';

/**
 * Per-period counters for limited features (Backend PRD §4.5), e.g. practice sessions per
 * puzzle date. Incremented atomically with a conditional upsert.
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
