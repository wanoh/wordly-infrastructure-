import { and, between, eq, sql } from 'drizzle-orm';
import { dailyChallenges, games, words } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import { addDays } from './daily-time.ts';
import { latestPublishedList, wordsOf } from './published-lists.ts';
import { planSchedule } from './schedule-plan.ts';

/** No answer repeats within this many days of another use (Implementation Plan M2-4). */
export const REPEAT_WINDOW_DAYS = 365;

export interface ScheduleResult {
  created: number;
  alreadyScheduled: number;
  /** Last date that now has a puzzle (counts only; words are never printed — L5). */
  scheduledThrough: string;
}

/**
 * `schedule:generate` (Backend PRD §7): fills missing dates in [from, from+days) with a
 * CSPRNG shuffle of the published answer list, excluding any word used within 365 days of
 * the range. Existing dates are never changed, so a re-run cannot alter a live puzzle.
 */
export async function generateSchedule(
  db: Database,
  input: { gameId: string; language: string; from: string; days: number },
): Promise<ScheduleResult> {
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 400) {
    throw new Error('days must be an integer between 1 and 400');
  }
  const [game] = await db.select().from(games).where(eq(games.id, input.gameId)).limit(1);
  if (game === undefined) throw new Error(`Unknown game ${input.gameId}`);
  if (!game.config.languages.includes(input.language)) {
    throw new Error(`Game ${game.id} is not offered in ${input.language}`);
  }
  const list = await latestPublishedList(db, {
    language: input.language,
    kind: 'answer',
    wordLength: game.wordLength,
  });
  if (list === undefined) {
    throw new Error(`No published ${input.language} answer list of length ${game.wordLength}`);
  }
  const candidates = await wordsOf(db, list.id);
  const idByWord = new Map(candidates.map((c) => [c.word, c.id]));
  const to = addDays(input.from, input.days - 1);
  const dates = Array.from({ length: input.days }, (_, i) => addDays(input.from, i));

  return db.transaction(async (tx) => {
    // Serialize generators for this game/language (CLI runs, future admin action).
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`schedule:${game.id}:${input.language}`}))`,
    );
    const scope = and(
      eq(dailyChallenges.gameId, game.id),
      eq(dailyChallenges.language, input.language),
    );
    const existing = await tx
      .select({ date: dailyChallenges.puzzleDate })
      .from(dailyChallenges)
      .where(and(scope, between(dailyChallenges.puzzleDate, input.from, to)));
    const taken = new Set(existing.map((e) => e.date));
    const missing = dates.filter((d) => !taken.has(d));

    // Compare by word text: a word keeps its identity across list versions.
    const recent = await tx
      .select({ word: words.word })
      .from(dailyChallenges)
      .innerJoin(words, eq(words.id, dailyChallenges.wordId))
      .where(
        and(
          scope,
          between(
            dailyChallenges.puzzleDate,
            addDays(input.from, -REPEAT_WINDOW_DAYS),
            addDays(to, REPEAT_WINDOW_DAYS),
          ),
        ),
      );
    const plan = planSchedule({
      dates: missing,
      candidates: [...idByWord.keys()],
      excluded: new Set(recent.map((r) => r.word)),
    });
    if (plan.length > 0) {
      await tx.insert(dailyChallenges).values(
        plan.map((p) => ({
          gameId: game.id,
          language: input.language,
          puzzleDate: p.date,
          wordId: idByWord.get(p.word) ?? '',
        })),
      );
    }
    return { created: plan.length, alreadyScheduled: taken.size, scheduledThrough: to };
  });
}
