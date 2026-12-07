import { eq } from 'drizzle-orm';
import { games } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import { latestPublishedList, wordsOf } from './published-lists.ts';

/** Redis channel the import CLI publishes to after publishing a list (Backend PRD §7). */
export const WORDS_PUBLISHED_CHANNEL = 'wordplay:words:published';

interface LoadedSet {
  /** Allowed guesses = allowed list ∪ answer list. */
  allowed: ReadonlySet<string>;
  /** Current answer candidates (practice picks from these in M2-5). */
  answers: readonly { id: string; word: string }[];
  versions: { answer: string | null; allowed: string | null };
}

const key = (language: string, wordLength: number) => `${language}:${wordLength}`;

/**
 * In-memory word sets per (language, word length) for every active game (Backend PRD §7).
 * Swapped atomically on reload so lookups never see a half-loaded set.
 */
export class WordSets {
  readonly #db: Database;
  #sets = new Map<string, LoadedSet>();

  constructor(db: Database) {
    this.#db = db;
  }

  async load(): Promise<{ key: string; allowed: number; answers: number }[]> {
    const activeGames = await this.#db.select().from(games).where(eq(games.active, true));
    const wanted = new Map<string, { language: string; wordLength: number }>();
    for (const g of activeGames) {
      for (const language of g.config.languages) {
        wanted.set(key(language, g.wordLength), { language, wordLength: g.wordLength });
      }
    }
    const next = new Map<string, LoadedSet>();
    for (const [k, spec] of wanted) {
      const answerList = await latestPublishedList(this.#db, { ...spec, kind: 'answer' });
      const allowedList = await latestPublishedList(this.#db, { ...spec, kind: 'allowed' });
      const answers = answerList ? await wordsOf(this.#db, answerList.id) : [];
      const allowedWords = allowedList ? await wordsOf(this.#db, allowedList.id) : [];
      next.set(k, {
        allowed: new Set([...allowedWords.map((w) => w.word), ...answers.map((a) => a.word)]),
        answers,
        versions: { answer: answerList?.version ?? null, allowed: allowedList?.version ?? null },
      });
    }
    this.#sets = next;
    return [...next].map(([k, s]) => ({
      key: k,
      allowed: s.allowed.size,
      answers: s.answers.length,
    }));
  }

  /** Is `word` (already normalized) a valid guess? */
  isAllowed(language: string, wordLength: number, word: string): boolean {
    return this.#sets.get(key(language, wordLength))?.allowed.has(word) ?? false;
  }

  answers(language: string, wordLength: number): readonly { id: string; word: string }[] {
    return this.#sets.get(key(language, wordLength))?.answers ?? [];
  }
}
