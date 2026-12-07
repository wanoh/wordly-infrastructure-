import { addDays } from './daily-time.ts';

/** One finished daily session. Practice and match sessions never count (L29). */
export interface DailyResult {
  puzzleDate: string;
  won: boolean;
  attemptsUsed: number;
}

export interface StatsProjection {
  played: number;
  won: number;
  /** Streak ending at `lastDailyDate`; decays at read time (see `currentStreakOn`). */
  currentStreak: number;
  maxStreak: number;
  /** Wins by attempts used; index 0 = solved in one. Length = game max attempts. */
  guessDistribution: number[];
  lastDailyDate: string | null;
}

/**
 * `player_stats` is a projection rebuilt from finished daily sessions (Backend PRD §4.2).
 * A streak counts consecutive puzzle dates won; a loss or a skipped date resets it.
 */
export function projectStats(
  results: readonly DailyResult[],
  maxAttempts: number,
): StatsProjection {
  const sorted = [...results].sort((a, b) => a.puzzleDate.localeCompare(b.puzzleDate));
  const guessDistribution = Array.from({ length: maxAttempts }, () => 0);
  let won = 0;
  let current = 0;
  let max = 0;
  let previous: string | null = null;
  for (const r of sorted) {
    if (r.won) {
      if (!Number.isInteger(r.attemptsUsed) || r.attemptsUsed < 1 || r.attemptsUsed > maxAttempts) {
        throw new RangeError('projectStats: attemptsUsed out of range for a win');
      }
      won++;
      guessDistribution[r.attemptsUsed - 1] = (guessDistribution[r.attemptsUsed - 1] ?? 0) + 1;
      current = previous !== null && addDays(previous, 1) === r.puzzleDate ? current + 1 : 1;
      max = Math.max(max, current);
    } else {
      current = 0;
    }
    previous = r.puzzleDate;
  }
  return {
    played: sorted.length,
    won,
    currentStreak: current,
    maxStreak: max,
    guessDistribution,
    lastDailyDate: previous,
  };
}

/** The streak survives until a whole puzzle date passes without a daily result. */
export function currentStreakOn(
  stats: Pick<StatsProjection, 'currentStreak' | 'lastDailyDate'>,
  today: string,
): number {
  if (stats.lastDailyDate === null) return 0;
  return stats.lastDailyDate >= addDays(today, -1) ? stats.currentStreak : 0;
}
