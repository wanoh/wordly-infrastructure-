import { randomInt } from 'node:crypto';
import { addDays } from './daily-time.ts';

/** Practice never serves a word scheduled for the past 1 or next 7 dates (General PRD §7.2). */
export const PRACTICE_EXCLUDE_PAST_DAYS = 1;
export const PRACTICE_EXCLUDE_FUTURE_DAYS = 7;

export function practiceExcludedDates(today: string): string[] {
  const out: string[] = [];
  for (let d = -PRACTICE_EXCLUDE_PAST_DAYS; d <= PRACTICE_EXCLUDE_FUTURE_DAYS; d++) {
    out.push(addDays(today, d));
  }
  return out;
}

/** Uniform CSPRNG pick among answers whose text is not excluded. */
export function pickPracticeWord<T extends { word: string }>(
  answers: readonly T[],
  excluded: ReadonlySet<string>,
): T | undefined {
  const eligible = answers.filter((a) => !excluded.has(a.word));
  if (eligible.length === 0) return undefined;
  return eligible[randomInt(eligible.length)];
}
