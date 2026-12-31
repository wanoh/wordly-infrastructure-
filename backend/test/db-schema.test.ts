import {
  COSMETIC_CATEGORIES,
  COSMETIC_SOURCE_RULES,
  GEM_ACTOR_TYPES,
  INVENTORY_SOURCES,
  PAYMENT_CHANNELS,
  PURCHASE_KINDS,
  PURCHASE_STATUSES,
  REFUND_METHODS,
  REFUND_STATUSES,
  GEM_BUCKETS,
  GEM_TRANSACTION_TYPES,
  MATCH_PLAYER_STATUSES,
  MATCH_STATUSES,
  REWARD_BUCKETS,
  REWARD_PERIODS,
  ROOM_CODE_ALPHABET,
  ROOM_ROLES,
  ROOM_STATUSES,
  ACHIEVEMENT_PERIODS,
  ATTESTATION_STATUSES,
} from '@wordplay/schemas';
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
      'achievement_attestations',
      'achievement_rules',
      'achievements',
      'audit_logs',
      'auth_identities',
      'chain_events',
      'chain_transactions',
      'consents',
      'cosmetic_items',
      'daily_challenges',
      'devices',
      'equipped_items',
      'feature_flags',
      'game_sessions',
      'games',
      'gem_accounts',
      'gem_ledger_entries',
      'gem_products',
      'gem_transactions',
      'guesses',
      'idempotency_records',
      'indexer_cursors',
      'match_events',
      'match_players',
      'matches',
      'moderation_reports',
      'payment_scan_cursors',
      'plan_features',
      'plan_versions',
      'player_achievements',
      'player_inventory',
      'player_profiles',
      'player_stats',
      'players',
      'purchase_events',
      'purchase_orders',
      'refund_records',
      'reward_claims',
      'reward_rules',
      'room_members',
      'rooms',
      'sessions',
      'subscription_events',
      'subscription_periods',
      'subscription_plans',
      'subscriptions',
      'unmatched_payments',
      'usage_counters',
      'used_payment_txs',
      'wallet_challenges',
      'wallets',
      'word_lists',
      'words',
    ]);
  });

  it('mirrors the room enums of @wordplay/schemas', () => {
    expect([...schema.DB_ROOM_STATUSES]).toEqual([...ROOM_STATUSES]);
    expect([...schema.DB_ROOM_ROLES]).toEqual([...ROOM_ROLES]);
    expect(schema.DB_ROOM_CODE_ALPHABET).toBe(ROOM_CODE_ALPHABET);
  });

  it('mirrors the match enums of @wordplay/schemas', () => {
    expect([...schema.DB_MATCH_STATUSES]).toEqual([...MATCH_STATUSES]);
    expect([...schema.DB_MATCH_PLAYER_STATUSES]).toEqual([...MATCH_PLAYER_STATUSES]);
  });

  it('mirrors the gem enums of @wordplay/schemas', () => {
    expect([...schema.DB_GEM_BUCKETS]).toEqual([...GEM_BUCKETS]);
    expect([...schema.DB_GEM_TRANSACTION_TYPES]).toEqual([...GEM_TRANSACTION_TYPES]);
    expect([...schema.DB_GEM_ACTOR_TYPES]).toEqual([...GEM_ACTOR_TYPES]);
    expect([...schema.DB_REWARD_BUCKETS]).toEqual([...REWARD_BUCKETS]);
    expect([...schema.DB_REWARD_PERIODS]).toEqual([...REWARD_PERIODS]);
  });

  it('mirrors the achievement enums of @wordplay/schemas', () => {
    expect([...schema.DB_ACHIEVEMENT_PERIODS]).toEqual([...ACHIEVEMENT_PERIODS]);
    expect([...schema.DB_ATTESTATION_STATUSES]).toEqual([...ATTESTATION_STATUSES]);
  });

  it('mirrors the cosmetic enums of @wordplay/schemas', () => {
    expect([...schema.DB_COSMETIC_CATEGORIES]).toEqual([...COSMETIC_CATEGORIES]);
    expect([...schema.DB_COSMETIC_SOURCE_RULES]).toEqual([...COSMETIC_SOURCE_RULES]);
    expect([...schema.DB_INVENTORY_SOURCES]).toEqual([...INVENTORY_SOURCES]);
  });

  it('mirrors the payment enums of @wordplay/schemas', () => {
    expect([...schema.DB_PURCHASE_KINDS]).toEqual([...PURCHASE_KINDS]);
    expect([...schema.DB_PURCHASE_STATUSES]).toEqual([...PURCHASE_STATUSES]);
    expect([...schema.DB_PAYMENT_CHANNELS]).toEqual([...PAYMENT_CHANNELS]);
    expect([...schema.DB_REFUND_STATUSES]).toEqual([...REFUND_STATUSES]);
    expect([...schema.DB_REFUND_METHODS]).toEqual([...REFUND_METHODS]);
  });

  it('sqlList quotes and escapes values', () => {
    expect(sqlList(['a', "o'k"])).toBe("'a', 'o''k'");
  });
});
