import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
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
import { bytea, idColumn, sqlList } from './columns.ts';
import { games } from './games.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Mirror `ROOM_STATUSES`, `ROOM_ROLES` and `ROOM_CODE_ALPHABET` in `@wordplay/schemas`
 * (drizzle-kit cannot load that ESM package); `test/db-schema.test.ts` asserts they match.
 */
export const DB_ROOM_STATUSES = ['open', 'in_match', 'closed', 'expired'] as const;
export const DB_ROOM_ROLES = ['host', 'player'] as const;
export const DB_ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Room statuses that hold their code and count as "the room a player is in". */
export const LIVE_ROOM_STATUSES = ['open', 'in_match'] as const;

/**
 * Backend PRD §4.3. `expires_at` slides forward on every room event (idle timeout); the
 * expiry job moves idle open rooms to `expired`. A code is unique among live rooms only,
 * so codes are reused once a room has closed or expired.
 */
export const rooms = pgTable(
  'rooms',
  {
    id: idColumn(),
    code: char('code', { length: 6 }).notNull(),
    /** SHA-256 of the invite token (the token itself is never stored). */
    inviteTokenHash: bytea('invite_token_hash').notNull().unique(),
    hostPlayerId: uuid('host_player_id')
      .notNull()
      .references(() => players.id),
    gameId: text('game_id')
      .notNull()
      .references(() => games.id),
    capacity: integer('capacity').notNull(),
    status: text('status', { enum: DB_ROOM_STATUSES }).notNull().default('open'),
    /** Rises with every change to the room; orders `room:state` events (Backend PRD §8). */
    seq: bigint('seq', { mode: 'number' }).notNull().default(0),
    settings: jsonb('settings').$type<Record<string, never>>().notNull().default({}),
    themeItemId: uuid('theme_item_id'), // FK to cosmetic_items added in M5-3
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('rooms_live_code_key')
      .on(t.code)
      .where(sql.raw(`status in (${sqlList(LIVE_ROOM_STATUSES)})`)),
    index('rooms_open_expires_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'open'`),
    check('rooms_code_check', sql.raw(`code ~ '^[${DB_ROOM_CODE_ALPHABET}]{6}$'`)),
    check('rooms_status_check', sql.raw(`status in (${sqlList(DB_ROOM_STATUSES)})`)),
    check('rooms_capacity_check', sql`${t.capacity} between 2 and 8`),
    check('rooms_seq_check', sql`${t.seq} >= 0`),
    check('rooms_invite_token_hash_check', sql`length(${t.inviteTokenHash}) = 32`),
  ],
);

/**
 * Backend PRD §4.3. A row stays after the player leaves (`left_at`), so past members can
 * still read the room. A player is a current member of at most one room, and every room
 * has at most one current host (both enforced by partial unique indexes).
 */
export const roomMembers = pgTable(
  'room_members',
  {
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    role: text('role', { enum: DB_ROOM_ROLES }).notNull(),
    ready: boolean('ready').notNull().default(false),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    leftAt: ts('left_at'),
  },
  (t) => [
    primaryKey({ columns: [t.roomId, t.playerId] }),
    uniqueIndex('room_members_one_room_key')
      .on(t.playerId)
      .where(sql`${t.leftAt} is null`),
    uniqueIndex('room_members_one_host_key')
      .on(t.roomId)
      .where(sql`${t.role} = 'host' and ${t.leftAt} is null`),
    check('room_members_role_check', sql.raw(`role in (${sqlList(DB_ROOM_ROLES)})`)),
    check('room_members_left_ready_check', sql`${t.leftAt} is null or not ${t.ready}`),
  ],
);
