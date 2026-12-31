import { z } from 'zod';

/**
 * Achievement conditions (Backend PRD §12), stored in `achievement_rules.rule` and
 * evaluated server-side on domain events from authoritative records only:
 * - `daily_wins`: total daily puzzles won (all games) reached `wins` (on a won daily).
 * - `daily_streak`: the daily win streak of the game just played reached `streak`.
 * - `h2h_wins`: qualifying head-to-head wins reached `wins` (see `qualifiesAsH2hWin`).
 * Thresholds are "at least", so a missed evaluation is caught on the next event and the
 * unique award row keeps it one-time.
 */
export const AchievementRule = z.discriminatedUnion('trigger', [
  z.object({ trigger: z.literal('daily_wins'), wins: z.int().min(1).max(100_000) }),
  z.object({ trigger: z.literal('daily_streak'), streak: z.int().min(2).max(3650) }),
  z.object({ trigger: z.literal('h2h_wins'), wins: z.int().min(1).max(100_000) }),
]);
export type AchievementRule = z.output<typeof AchievementRule>;

export type AchievementEvent =
  { kind: 'daily_won'; dailyWins: number; streak: number } | { kind: 'h2h_won'; h2hWins: number };

/** Whether the rule is met by the facts of this event. */
export function ruleMet(rule: AchievementRule, event: AchievementEvent): boolean {
  switch (rule.trigger) {
    case 'daily_wins':
      return event.kind === 'daily_won' && event.dailyWins >= rule.wins;
    case 'daily_streak':
      return event.kind === 'daily_won' && event.streak >= rule.streak;
    case 'h2h_wins':
      return event.kind === 'h2h_won' && event.h2hWins >= rule.wins;
  }
}

/**
 * A head-to-head win that counts towards achievements (LOOPHOLES L9/L10: farming with a
 * second account): rank 1 and solved, against at least one opponent who made a guess.
 */
export function qualifiesAsH2hWin(
  player: { rank: number | null; status: string },
  opponents: readonly { attemptsUsed: number }[],
): boolean {
  return (
    player.rank === 1 && player.status === 'solved' && opponents.some((o) => o.attemptsUsed > 0)
  );
}

/** Account age that makes a player without a verified wallet eligible (Backend PRD §12). */
export function eligibleFrom(createdAt: Date, minAccountAgeDays: number): Date {
  return new Date(createdAt.getTime() + minAccountAgeDays * 86_400_000);
}
