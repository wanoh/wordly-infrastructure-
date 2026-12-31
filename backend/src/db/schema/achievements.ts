import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { bytea, citext, idColumn, sqlList } from './columns.ts';
import { chainTransactions } from './chain.ts';
import { players } from './identity.ts';
import { cosmeticItems } from './inventory.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Mirror `ACHIEVEMENT_PERIODS` / `ATTESTATION_STATUSES` (db-schema test). */
export const DB_ACHIEVEMENT_PERIODS = ['none', 'season', 'month'] as const;
export const DB_ATTESTATION_STATUSES = [
  'queued',
  'submitted',
  'confirmed',
  'failed',
  'revoked',
  'skipped',
] as const;

/**
 * The catalogue (Backend PRD §4.7). `onchain_id` (not in the PRD table) is the bytes32 the
 * registry knows it by: keccak256 of the key, defined on-chain by the curator.
 * `cosmetic_item_id` (not in the PRD table) is the cosmetic an award unlocks.
 */
export const achievements = pgTable(
  'achievements',
  {
    id: idColumn(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    icon: text('icon').notNull(),
    onchainEligible: boolean('onchain_eligible').notNull().default(false),
    onchainId: bytea('onchain_id').notNull().unique(),
    repeatable: boolean('repeatable').notNull().default(false),
    period: text('period', { enum: DB_ACHIEVEMENT_PERIODS }).notNull().default('none'),
    cosmeticItemId: uuid('cosmetic_item_id').references(() => cosmeticItems.id),
    active: boolean('active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('achievements_period_check', sql.raw(`period in (${sqlList(DB_ACHIEVEMENT_PERIODS)})`)),
    check('achievements_key_format', sql`${t.key} ~ '^[a-z0-9_]{1,64}$'`),
    check('achievements_onchain_id_length', sql`octet_length(${t.onchainId}) = 32`),
  ],
);

/** Versioned rule per achievement; the highest version applies (immutable once written). */
export const achievementRules = pgTable(
  'achievement_rules',
  {
    id: idColumn(),
    achievementId: uuid('achievement_id')
      .notNull()
      .references(() => achievements.id),
    version: integer('version').notNull(),
    rule: jsonb('rule').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [unique('achievement_rules_version_key').on(t.achievementId, t.version)],
);

/** One award per player, achievement and period (Backend PRD §4.7). */
export const playerAchievements = pgTable(
  'player_achievements',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    achievementId: uuid('achievement_id')
      .notNull()
      .references(() => achievements.id),
    periodKey: bigint('period_key', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    awardedAt: ts('awarded_at').notNull().defaultNow(),
    /** What earned it: `{ source: 'game_session' | 'match', id, rule version }`. No personal data. */
    evidence: jsonb('evidence').notNull().default({}),
  },
  (t) => [
    unique('player_achievements_award_key').on(t.playerId, t.achievementId, t.periodKey),
    index('player_achievements_player_idx').on(t.playerId, t.awardedAt),
    check('player_achievements_period_key_check', sql`${t.periodKey} >= 0`),
  ],
);

/**
 * Publication of an award on Celo (Backend PRD §4.7, §12). `player_ref` is the keyed
 * pseudonym; `subject_address` is set only with the player's `onchain_publish` consent and
 * a verified wallet. `chain_tx_id` is the relayer broadcast that carried it.
 */
export const achievementAttestations = pgTable(
  'achievement_attestations',
  {
    id: idColumn(),
    playerAchievementId: uuid('player_achievement_id')
      .notNull()
      .unique()
      .references(() => playerAchievements.id),
    claimId: bytea('claim_id').notNull().unique(),
    playerRef: bytea('player_ref').notNull(),
    subjectAddress: citext('subject_address'),
    status: text('status', { enum: DB_ATTESTATION_STATUSES }).notNull().default('queued'),
    chainTxId: uuid('chain_tx_id').references(() => chainTransactions.id),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('achievement_attestations_status_idx').on(t.status, t.createdAt),
    check(
      'achievement_attestations_status_check',
      sql.raw(`status in (${sqlList(DB_ATTESTATION_STATUSES)})`),
    ),
    check(
      'achievement_attestations_subject_format',
      sql`${t.subjectAddress} IS NULL OR ${t.subjectAddress}::text ~ '^0x[0-9a-f]{40}$'`,
    ),
    check('achievement_attestations_claim_id_length', sql`octet_length(${t.claimId}) = 32`),
    check('achievement_attestations_player_ref_length', sql`octet_length(${t.playerRef}) = 32`),
  ],
);
