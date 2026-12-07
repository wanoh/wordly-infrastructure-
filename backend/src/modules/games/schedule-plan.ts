import { randomInt } from 'node:crypto';

/** Fisher–Yates with `crypto.randomInt` (Backend PRD §7). Returns a new array. */
export function cryptoShuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Picks one distinct word per date from `candidates` minus `excluded` (words used within
 * the repeat window). The schedule is never derivable from the date (General PRD §7.2).
 */
export function planSchedule(input: {
  dates: readonly string[];
  candidates: readonly string[];
  excluded: ReadonlySet<string>;
}): { date: string; word: string }[] {
  const eligible = [...new Set(input.candidates)].filter((w) => !input.excluded.has(w));
  if (eligible.length < input.dates.length) {
    throw new Error(
      `Only ${eligible.length} eligible answer words for ${input.dates.length} dates; import a larger answer list or schedule fewer days`,
    );
  }
  const picked = cryptoShuffle(eligible).slice(0, input.dates.length);
  return picked.map((word, i) => ({ date: input.dates[i] ?? '', word }));
}
