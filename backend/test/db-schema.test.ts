import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema/index.ts';
import { sqlList } from '../src/db/schema/columns.ts';

describe('db schema', () => {
  it('defines the identity and ops tables', () => {
    const tables = Object.values(schema)
      .filter((value) => is(value, PgTable))
      .map((table) => getTableName(table))
      .sort();
    expect(tables).toEqual([
      'audit_logs',
      'auth_identities',
      'consents',
      'daily_challenges',
      'devices',
      'feature_flags',
      'game_sessions',
      'games',
      'guesses',
      'idempotency_records',
      'moderation_reports',
      'plan_features',
      'plan_versions',
      'player_profiles',
      'player_stats',
      'players',
      'sessions',
      'subscription_plans',
      'subscriptions',
      'usage_counters',
      'wallet_challenges',
      'wallets',
      'word_lists',
      'words',
    ]);
  });

  it('sqlList quotes and escapes values', () => {
    expect(sqlList(['a', "o'k"])).toBe("'a', 'o''k'");
  });
});
