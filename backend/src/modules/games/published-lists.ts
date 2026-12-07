import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { wordLists, words } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import type { WordListKind } from './word-list.service.ts';

/** The latest published list for (language, kind, length), or undefined. */
export async function latestPublishedList(
  db: Database,
  key: { language: string; kind: WordListKind; wordLength: number },
) {
  const [list] = await db
    .select({ id: wordLists.id, version: wordLists.version })
    .from(wordLists)
    .where(
      and(
        eq(wordLists.language, key.language),
        eq(wordLists.kind, key.kind),
        eq(wordLists.wordLength, key.wordLength),
        isNotNull(wordLists.publishedAt),
      ),
    )
    .orderBy(desc(wordLists.publishedAt), desc(wordLists.createdAt))
    .limit(1);
  return list;
}

export async function wordsOf(db: Database, listId: string) {
  return db.select({ id: words.id, word: words.word }).from(words).where(eq(words.listId, listId));
}
