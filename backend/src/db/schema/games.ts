import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const WORD_LIST_KINDS = ['answer', 'allowed'] as const;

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
