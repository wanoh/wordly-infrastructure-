import type { Language } from '@wordplay/game-engine';
import { and, eq, isNull } from 'drizzle-orm';
import type { WORD_LIST_KINDS } from '../../db/schema/index.ts';
import { wordLists, words } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import { canonicalChecksum, parseWordList, sha256Hex, type WordListProblem } from './word-list.ts';

export type WordListKind = (typeof WORD_LIST_KINDS)[number];

export class WordListImportError extends Error {
  override readonly name = 'WordListImportError';
  readonly problems: readonly WordListProblem[];
  constructor(message: string, problems: readonly WordListProblem[] = []) {
    super(message);
    this.problems = problems;
  }
}

export interface ImportInput {
  content: string;
  language: Language;
  kind: WordListKind;
  wordLength: number;
  version: string;
  license: string;
  source: string;
  /** SHA-256 of the raw file as published by the source; refuses tampered downloads. */
  expectedSha256?: string;
  publish: boolean;
}

export interface ImportResult {
  status: 'created' | 'unchanged';
  listId: string;
  wordCount: number;
  checksum: string;
  published: boolean;
}

const INSERT_CHUNK = 1000;

/**
 * `words:import` (Implementation Plan M2-4). Versions are immutable: re-importing the same
 * content is a no-op, different content under an existing version is refused.
 */
export async function importWordList(db: Database, input: ImportInput): Promise<ImportResult> {
  if (input.license.trim().length === 0)
    throw new WordListImportError('A licence is required (D-08)');
  if (input.source.trim().length === 0) throw new WordListImportError('A source is required');
  if (input.expectedSha256 !== undefined) {
    const actual = sha256Hex(input.content);
    if (actual !== input.expectedSha256.toLowerCase()) {
      throw new WordListImportError(`File SHA-256 ${actual} does not match the expected value`);
    }
  }
  const parsed = parseWordList(input.content, {
    wordLength: input.wordLength,
    language: input.language,
  });
  if (parsed.problems.length > 0) {
    throw new WordListImportError(
      `${parsed.problems.length} invalid or duplicate line(s); fix the source file`,
      parsed.problems,
    );
  }
  if (parsed.words.length === 0) throw new WordListImportError('The list is empty');
  const checksum = canonicalChecksum(parsed.words);
  const now = new Date();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(wordLists)
      .where(
        and(
          eq(wordLists.language, input.language),
          eq(wordLists.kind, input.kind),
          eq(wordLists.wordLength, input.wordLength),
          eq(wordLists.version, input.version),
        ),
      )
      .limit(1);

    if (existing !== undefined) {
      if (existing.checksum !== checksum) {
        throw new WordListImportError(
          `Version ${input.version} already exists with different content (checksum ${existing.checksum}); use a new version`,
        );
      }
      let published = existing.publishedAt !== null;
      if (input.publish && !published) {
        await tx
          .update(wordLists)
          .set({ publishedAt: now })
          .where(and(eq(wordLists.id, existing.id), isNull(wordLists.publishedAt)));
        published = true;
      }
      return {
        status: 'unchanged',
        listId: existing.id,
        wordCount: existing.wordCount,
        checksum,
        published,
      };
    }

    const [list] = await tx
      .insert(wordLists)
      .values({
        language: input.language,
        kind: input.kind,
        wordLength: input.wordLength,
        version: input.version,
        checksum,
        license: input.license.trim(),
        source: input.source.trim(),
        wordCount: parsed.words.length,
        createdAt: now,
        publishedAt: input.publish ? now : null,
      })
      .returning({ id: wordLists.id });
    if (!list) throw new Error('word list insert returned no row');
    for (let i = 0; i < parsed.words.length; i += INSERT_CHUNK) {
      await tx
        .insert(words)
        .values(parsed.words.slice(i, i + INSERT_CHUNK).map((word) => ({ listId: list.id, word })));
    }
    return {
      status: 'created',
      listId: list.id,
      wordCount: parsed.words.length,
      checksum,
      published: input.publish,
    };
  });
}
