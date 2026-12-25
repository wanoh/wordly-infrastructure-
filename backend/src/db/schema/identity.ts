import { sql } from 'drizzle-orm';
import {
  char,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { bytea, citext, idColumn, sqlList } from './columns.ts';
import { cosmeticItems } from './inventory.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

export const PLAYER_STATUSES = ['active', 'suspended', 'deleted'] as const;
export const VISIBILITIES = ['public', 'private'] as const;
export const MODERATION_STATUSES = ['ok', 'pending', 'hidden'] as const;
export const AUTH_PROVIDERS = ['minipay', 'privy'] as const;
export const WALLET_TYPES = ['minipay_eoa', 'smart_account'] as const;
export const WALLET_VERIFICATIONS = ['asserted', 'provider_verified', 'onchain_verified'] as const;
export const DEVICE_TRUST = ['asserted', 'verified'] as const;
export const SESSION_CHANNELS = ['minipay', 'web', 'admin'] as const;
export const CONSENT_KINDS = ['terms', 'privacy', 'onchain_publish', 'analytics'] as const;

/** Backend PRD §4.1 */
export const players = pgTable(
  'players',
  {
    id: idColumn(),
    publicHandle: text('public_handle').notNull().unique(),
    status: text('status', { enum: PLAYER_STATUSES }).notNull().default('active'),
    createdAt: createdAt(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    check('players_status_check', sql.raw(`${t.status.name} in (${sqlList(PLAYER_STATUSES)})`)),
  ],
);

export const playerProfiles = pgTable(
  'player_profiles',
  {
    playerId: uuid('player_id')
      .primaryKey()
      .references(() => players.id),
    // Null until onboarding: the profile stub is created with the player (§6.1).
    nickname: text('nickname'),
    nicknameNorm: text('nickname_norm').unique(),
    bio: varchar('bio', { length: 160 }),
    // The equipped avatar (mirror of `equipped_items` slot `avatar`, written together).
    avatarItemId: uuid('avatar_item_id').references((): AnyPgColumn => cosmeticItems.id),
    countryCode: char('country_code', { length: 2 }),
    language: text('language').notNull().default('en'),
    visibility: text('visibility', { enum: VISIBILITIES }).notNull().default('private'),
    moderationStatus: text('moderation_status', { enum: MODERATION_STATUSES })
      .notNull()
      .default('ok'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('player_profiles_visibility_check', sql.raw(`visibility in (${sqlList(VISIBILITIES)})`)),
    check(
      'player_profiles_moderation_status_check',
      sql.raw(`moderation_status in (${sqlList(MODERATION_STATUSES)})`),
    ),
    check('player_profiles_country_code_check', sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
  ],
);

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    provider: text('provider', { enum: AUTH_PROVIDERS }).notNull(),
    providerSubject: text('provider_subject').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('auth_identities_provider_subject_key').on(t.provider, t.providerSubject),
    index('auth_identities_player_id_idx').on(t.playerId),
    check('auth_identities_provider_check', sql.raw(`provider in (${sqlList(AUTH_PROVIDERS)})`)),
  ],
);

export const wallets = pgTable(
  'wallets',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    chainId: integer('chain_id').notNull(),
    address: citext('address').notNull(),
    walletType: text('wallet_type', { enum: WALLET_TYPES }).notNull(),
    verification: text('verification', { enum: WALLET_VERIFICATIONS }).notNull(),
    verifiedAt: ts('verified_at'),
    verifiedRef: text('verified_ref'),
    linkedAt: ts('linked_at').notNull().defaultNow(),
    unlinkedAt: ts('unlinked_at'),
  },
  (t) => [
    uniqueIndex('wallets_active_address_key')
      .on(t.chainId, t.address)
      .where(sql`${t.unlinkedAt} is null`),
    index('wallets_player_id_idx').on(t.playerId),
    // Cast to text: regex on citext is case-insensitive, and we require lowercase.
    check('wallets_address_check', sql`${t.address}::text ~ '^0x[0-9a-f]{40}$'`),
    check('wallets_wallet_type_check', sql.raw(`wallet_type in (${sqlList(WALLET_TYPES)})`)),
    check(
      'wallets_verification_check',
      sql.raw(`verification in (${sqlList(WALLET_VERIFICATIONS)})`),
    ),
  ],
);

export const devices = pgTable(
  'devices',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    credentialHash: bytea('credential_hash').notNull().unique(),
    trust: text('trust', { enum: DEVICE_TRUST }).notNull(),
    createdAt: createdAt(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    revokedAt: ts('revoked_at'),
    revokeReason: text('revoke_reason'),
  },
  (t) => [
    index('devices_player_id_idx').on(t.playerId),
    index('devices_wallet_id_idx').on(t.walletId),
    check('devices_trust_check', sql.raw(`trust in (${sqlList(DEVICE_TRUST)})`)),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    deviceId: uuid('device_id').references(() => devices.id),
    tokenHash: bytea('token_hash').notNull().unique(),
    channel: text('channel', { enum: SESSION_CHANNELS }).notNull(),
    createdAt: createdAt(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [
    index('sessions_player_id_idx').on(t.playerId),
    check('sessions_channel_check', sql.raw(`channel in (${sqlList(SESSION_CHANNELS)})`)),
  ],
);

export const consents = pgTable(
  'consents',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    kind: text('kind', { enum: CONSENT_KINDS }).notNull(),
    version: text('version').notNull(),
    grantedAt: ts('granted_at').notNull().defaultNow(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [
    index('consents_player_id_kind_idx').on(t.playerId, t.kind),
    // One active grant per document version: re-accepting the same version is a no-op.
    uniqueIndex('consents_active_version_key')
      .on(t.playerId, t.kind, t.version)
      .where(sql`${t.revokedAt} is null`),
    check('consents_kind_check', sql.raw(`kind in (${sqlList(CONSENT_KINDS)})`)),
  ],
);

export const CHALLENGE_PURPOSES = ['device_proof', 'link_wallet'] as const;

/**
 * Backend PRD §4.1 / §6.2. `device_credential_hash` binds the challenge to the browser that
 * requested it: only that browser (holding the matching `wp_device` cookie) can poll it or
 * receive the session once the proof confirms. `link_id` gets its FK with wallet_links (M8).
 */
export const walletChallenges = pgTable(
  'wallet_challenges',
  {
    id: idColumn(),
    address: citext('address').notNull(),
    chainId: integer('chain_id').notNull(),
    purpose: text('purpose', { enum: CHALLENGE_PURPOSES }).notNull(),
    challenge: bytea('challenge').notNull().unique(),
    linkId: uuid('link_id'),
    deviceCredentialHash: bytea('device_credential_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    txHash: citext('tx_hash').unique(),
  },
  (t) => [
    check('wallet_challenges_address_check', sql`${t.address}::text ~ '^0x[0-9a-f]{40}$'`),
    check('wallet_challenges_tx_hash_check', sql`${t.txHash}::text ~ '^0x[0-9a-f]{64}$'`),
    check(
      'wallet_challenges_purpose_check',
      sql.raw(`purpose in (${sqlList(CHALLENGE_PURPOSES)})`),
    ),
    check('wallet_challenges_challenge_length_check', sql`octet_length(${t.challenge}) = 32`),
  ],
);
