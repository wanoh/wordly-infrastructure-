import { sql } from 'drizzle-orm';
import {
  bigint,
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
import { gameSessions, games, words } from './games.ts';
import { players } from './identity.ts';
import { rooms } from './rooms.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Mirror `MATCH_STATUSES` / `MATCH_PLAYER_STATUSES` in `@wordplay/schemas` (drizzle-kit
 * cannot load that ESM package); `test/db-schema.test.ts` asserts they match.
 */
export const DB_MATCH_STATUSES = ['pending', 'active', 'completed', 'aborted'] as const;
export const DB_MATCH_PLAYER_STATUSES = [
  'active',
  'solved',
  'failed',
  'disconnected',
  'forfeited',
] as const;

/** Rules frozen when the match starts (D-06 values from config at that moment). */
export interface MatchConfig {
  language: string;
  wordLength: number;
  maxAttempts: number;
  durationSeconds: number;
  countdownSeconds: number;
  disconnectGraceSeconds: number;
}

/** One line of the stored result (handles are resolved when it is shown). */
export interface StoredResultEntry {
  playerId: string;
  rank: number;
  attempts: number;
  solvedAt: string | null;
  status: (typeof DB_MATCH_PLAYER_STATUSES)[number];
}

/** Backend PRD §4.3. `seq` orders every event of the match (Backend PRD §8). */
export const matches = pgTable(
  'matches',
  {
    id: idColumn(),
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id),
    gameId: text('game_id')
      .notNull()
      .references(() => games.id),
    answerWordId: uuid('answer_word_id')
      .notNull()
      .references(() => words.id),
    status: text('status', { enum: DB_MATCH_STATUSES }).notNull().default('pending'),
    config: jsonb('config').$type<MatchConfig>().notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull().default(0),
    startsAt: ts('starts_at').notNull(),
    deadlineAt: ts('deadline_at').notNull(),
    endedAt: ts('ended_at'),
    result: jsonb('result').$type<StoredResultEntry[]>(),
    version: integer('version').notNull().default(0),
  },
  (t) => [
    // At most one running match per room.
    uniqueIndex('matches_room_running_key')
      .on(t.roomId)
      .where(sql`${t.status} in ('pending', 'active')`),
    index('matches_room_idx').on(t.roomId, t.startsAt),
    index('matches_running_deadline_idx')
      .on(t.deadlineAt)
      .where(sql`${t.status} in ('pending', 'active')`),
    check('matches_status_check', sql.raw(`status in (${sqlList(DB_MATCH_STATUSES)})`)),
    check('matches_seq_check', sql`${t.seq} >= 0`),
    check('matches_deadline_check', sql`${t.deadlineAt} > ${t.startsAt}`),
    check(
      'matches_ended_check',
      sql`(${t.status} in ('completed', 'aborted')) = (${t.endedAt} is not null)`,
    ),
  ],
);

export const matchPlayers = pgTable(
  'match_players',
  {
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    sessionId: uuid('session_id')
      .notNull()
      .unique()
      .references(() => gameSessions.id),
    status: text('status', { enum: DB_MATCH_PLAYER_STATUSES }).notNull().default('active'),
    attemptsUsed: integer('attempts_used').notNull().default(0),
    solvedAt: ts('solved_at'),
    rank: integer('rank'),
  },
  (t) => [
    primaryKey({ columns: [t.matchId, t.playerId] }),
    index('match_players_player_idx').on(t.playerId),
    check(
      'match_players_status_check',
      sql.raw(`status in (${sqlList(DB_MATCH_PLAYER_STATUSES)})`),
    ),
    check(
      'match_players_solved_check',
      sql`(${t.status} = 'solved') = (${t.solvedAt} is not null)`,
    ),
    check('match_players_rank_check', sql`${t.rank} is null or ${t.rank} >= 1`),
  ],
);

/**
 * Append-only log of match state transitions (Backend PRD §8). Payloads hold attempt
 * counts and statuses, never letters, feedback or the answer before the end.
 */
export const matchEvents = pgTable(
  'match_events',
  {
    id: idColumn(),
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('match_events_seq_key').on(t.matchId, t.seq)],
);
