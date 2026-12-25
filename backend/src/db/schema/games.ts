import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';
import { matches } from './matches.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const WORD_LIST_KINDS = ['answer', 'allowed'] as const;
export const SESSION_MODES = ['daily', 'practice', 'match'] as const;
export const GAME_SESSION_STATUSES = ['active', 'won', 'lost', 'expired', 'abandoned'] as const;

/** Per-game settings that are not columns. */
export interface GameConfig {
  /** Languages this game is offered in; the first is the default. */
  languages: string[];
}

/** Backend PRD §4.2 */
export const games = pgTable(
  'games',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    wordLength: integer('word_length').notNull(),
    maxAttempts: integer('max_attempts').notNull(),
    modes: text('modes').array().notNull(),
    minTier: text('min_tier').notNull(),
    config: jsonb('config').$type<GameConfig>().notNull(),
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    check('games_id_check', sql`${t.id} ~ '^[a-z0-9_]{2,32}$'`),
    check('games_word_length_check', sql`${t.wordLength} between 3 and 10`),
    check('games_max_attempts_check', sql`${t.maxAttempts} between 1 and 10`),
  ],
);

/**
 * A versioned, immutable word list. `word_length` and `published_at` go beyond PRD §4.2:
 * the loader picks the latest published version per (language, kind, word_length).
 */
export const wordLists = pgTable(
  'word_lists',
  {
    id: idColumn(),
    language: text('language').notNull(),
    kind: text('kind', { enum: WORD_LIST_KINDS }).notNull(),
    wordLength: integer('word_length').notNull(),
    version: text('version').notNull(),
    /** SHA-256 (hex) of the canonical list: sorted unique words joined by "\n". */
    checksum: text('checksum').notNull(),
    license: text('license').notNull(),
    source: text('source').notNull(),
    wordCount: integer('word_count').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    publishedAt: ts('published_at'),
  },
  (t) => [
    uniqueIndex('word_lists_version_key').on(t.language, t.kind, t.wordLength, t.version),
    check('word_lists_kind_check', sql.raw(`kind in (${sqlList(WORD_LIST_KINDS)})`)),
    check('word_lists_checksum_check', sql`${t.checksum} ~ '^[0-9a-f]{64}$'`),
    check('word_lists_license_check', sql`length(trim(${t.license})) > 0`),
  ],
);

export const words = pgTable(
  'words',
  {
    id: idColumn(),
    listId: uuid('list_id')
      .notNull()
      .references(() => wordLists.id),
    word: text('word').notNull(),
  },
  (t) => [
    uniqueIndex('words_list_word_key').on(t.listId, t.word),
    check('words_word_check', sql`${t.word} ~ '^[A-Z]+$'`),
  ],
);

/** One global puzzle per game, language and date (General PRD §7.2). */
export const dailyChallenges = pgTable(
  'daily_challenges',
  {
    id: idColumn(),
    gameId: text('game_id')
      .notNull()
      .references(() => games.id),
    language: text('language').notNull(),
    puzzleDate: date('puzzle_date', { mode: 'string' }).notNull(),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('daily_challenges_date_key').on(t.gameId, t.language, t.puzzleDate),
    index('daily_challenges_word_idx').on(t.gameId, t.language, t.wordId),
  ],
);

/**
 * Backend PRD §4.2. `language` goes beyond the PRD (practice needs it to pick and check
 * words). Match sessions (`mode = 'match'`) point at their match.
 */
export const gameSessions = pgTable(
  'game_sessions',
  {
    id: idColumn(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    gameId: text('game_id')
      .notNull()
      .references(() => games.id),
    mode: text('mode', { enum: SESSION_MODES }).notNull(),
    language: text('language').notNull(),
    dailyChallengeId: uuid('daily_challenge_id').references(() => dailyChallenges.id),
    matchId: uuid('match_id').references((): AnyPgColumn => matches.id),
    answerWordId: uuid('answer_word_id')
      .notNull()
      .references(() => words.id),
    wordLength: integer('word_length').notNull(),
    maxAttempts: integer('max_attempts').notNull(),
    status: text('status', { enum: GAME_SESSION_STATUSES }).notNull().default('active'),
    attemptsUsed: integer('attempts_used').notNull().default(0),
    startedAt: ts('started_at').notNull().defaultNow(),
    endedAt: ts('ended_at'),
    expiresAt: ts('expires_at'),
    version: integer('version').notNull().default(0),
  },
  (t) => [
    // One daily session per player per puzzle (General PRD §7.2, acceptance 5).
    uniqueIndex('game_sessions_daily_key')
      .on(t.playerId, t.dailyChallengeId)
      .where(sql`${t.mode} = 'daily'`),
    // One open practice puzzle per player and game: starting again resumes it.
    uniqueIndex('game_sessions_practice_active_key')
      .on(t.playerId, t.gameId)
      .where(sql`${t.mode} = 'practice' and ${t.status} = 'active'`),
    index('game_sessions_player_active_idx')
      .on(t.playerId, t.gameId)
      .where(sql`${t.status} = 'active'`),
    index('game_sessions_player_game_idx').on(t.playerId, t.gameId, t.mode),
    check('game_sessions_mode_check', sql.raw(`mode in (${sqlList(SESSION_MODES)})`)),
    check('game_sessions_status_check', sql.raw(`status in (${sqlList(GAME_SESSION_STATUSES)})`)),
    check('game_sessions_match_check', sql`(${t.mode} = 'match') = (${t.matchId} is not null)`),
    check(
      'game_sessions_daily_challenge_check',
      sql`(${t.mode} = 'daily') = (${t.dailyChallengeId} is not null)`,
    ),
    check('game_sessions_attempts_check', sql`${t.attemptsUsed} between 0 and ${t.maxAttempts}`),
    check('game_sessions_ended_check', sql`(${t.status} = 'active') = (${t.endedAt} is null)`),
  ],
);

export const guesses = pgTable(
  'guesses',
  {
    id: idColumn(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => gameSessions.id),
    attemptNo: integer('attempt_no').notNull(),
    guess: text('guess').notNull(),
    /** Wire format, one of C|P|A per letter, e.g. "CPAAC". */
    feedback: text('feedback').notNull(),
    clientGuessId: uuid('client_guess_id').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('guesses_attempt_key').on(t.sessionId, t.attemptNo),
    uniqueIndex('guesses_client_guess_key').on(t.sessionId, t.clientGuessId),
    check('guesses_attempt_no_check', sql`${t.attemptNo} >= 1`),
    check('guesses_guess_check', sql`${t.guess} ~ '^[A-Z]+$'`),
    check(
      'guesses_feedback_check',
      sql`${t.feedback} ~ '^[CPA]+$' and length(${t.feedback}) = length(${t.guess})`,
    ),
  ],
);

/** Daily-mode projection, recomputed from finished daily sessions (Backend PRD §4.2). */
export const playerStats = pgTable(
  'player_stats',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    gameId: text('game_id')
      .notNull()
      .references(() => games.id),
    played: integer('played').notNull().default(0),
    won: integer('won').notNull().default(0),
    currentStreak: integer('current_streak').notNull().default(0),
    maxStreak: integer('max_streak').notNull().default(0),
    guessDistribution: integer('guess_distribution').array().notNull(),
    lastDailyDate: date('last_daily_date', { mode: 'string' }),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.playerId, t.gameId] })],
);
