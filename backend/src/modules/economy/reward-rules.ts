import type { RewardPeriod } from '@wordplay/schemas';
import { z } from 'zod';

/**
 * What reward rules mean (Backend PRD §9, L9). The amounts, caps and thresholds are data in
 * `reward_rules`; each rule names one trigger here in `conditions.trigger`.
 */

export const DailyCompletedConditions = z.strictObject({
  trigger: z.literal('daily_completed'),
  /** Only a solved puzzle counts (default: solved or not, as long as it was finished). */
  wonOnly: z.boolean().default(false),
});

export const DailyStreakConditions = z.strictObject({
  trigger: z.literal('daily_streak'),
  /** Paid when the daily win streak reaches exactly this length. */
  streak: z.int().min(2).max(3650),
});

/** Head-to-head win, with the anti-collusion rules of Backend PRD §9 / L9. */
export const MatchWonConditions = z.strictObject({
  trigger: z.literal('match_won'),
  /** Wins against the same opponent paid per day (per opponent pair). */
  pairCapPerDay: z.int().min(1).max(100).default(1),
  /** Matches shorter than this (start to end) pay nothing. */
  minMatchSeconds: z.int().min(0).max(3600).default(20),
  /** Every opponent must have made at least this many guesses. */
  opponentMinGuesses: z.int().min(0).max(100).default(1),
});

export const RewardConditions = z.discriminatedUnion('trigger', [
  DailyCompletedConditions,
  DailyStreakConditions,
  MatchWonConditions,
]);
export type RewardConditions = z.output<typeof RewardConditions>;
export type RewardTrigger = RewardConditions['trigger'];

/** Parses stored conditions; a malformed rule is skipped (and reported), never guessed at. */
export function parseConditions(value: unknown): RewardConditions | null {
  const parsed = RewardConditions.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** ISO-8601 week of a `YYYY-MM-DD` date, as `YYYY-Www`. */
export function isoWeekOf(date: string): string {
  const m = DATE.exec(date);
  if (m === null) throw new RangeError(`not a date: ${date}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const weekday = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  // The Thursday of this week decides the week-based year.
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${String(year)}-W${String(week).padStart(2, '0')}`;
}

/** The period a reward falls in, from the puzzle date of the action (D-07 time zone). */
export function periodOf(period: RewardPeriod, puzzleDate: string): string {
  switch (period) {
    case 'day':
      return puzzleDate;
    case 'week':
      return isoWeekOf(puzzleDate);
    case 'lifetime':
      return 'lifetime';
  }
}

/** Claim slots of a period: `<period>#1` … `<period>#<cap>` (unique per player and rule). */
export const periodSlot = (period: string, slot: number) => `${period}#${String(slot)}`;

export interface DailyFacts {
  status: 'won' | 'lost';
  /** Win streak after this result, if this is the player's latest daily. */
  streak: number;
}

export function dailyEligible(conditions: RewardConditions, facts: DailyFacts): boolean {
  switch (conditions.trigger) {
    case 'daily_completed':
      return !conditions.wonOnly || facts.status === 'won';
    case 'daily_streak':
      return facts.status === 'won' && facts.streak === conditions.streak;
    case 'match_won':
      return false;
  }
}

export interface MatchFacts {
  startedAt: Date;
  endedAt: Date;
  /** Attempts used by each other player in the match. */
  opponents: readonly { playerId: string; attemptsUsed: number }[];
  /** Today's paid wins of this rule against each opponent. */
  paidAgainst: ReadonlyMap<string, number>;
}

export type MatchVerdict =
  'eligible' | 'not_a_match_rule' | 'too_short' | 'opponent_idle' | 'pair_capped';

/** Whether a match win pays, for a player who won it (rank 1, solved). */
export function matchVerdict(conditions: RewardConditions, facts: MatchFacts): MatchVerdict {
  if (conditions.trigger !== 'match_won') return 'not_a_match_rule';
  const seconds = (facts.endedAt.getTime() - facts.startedAt.getTime()) / 1000;
  if (seconds < conditions.minMatchSeconds) return 'too_short';
  if (facts.opponents.length === 0) return 'opponent_idle';
  if (facts.opponents.some((o) => o.attemptsUsed < conditions.opponentMinGuesses)) {
    return 'opponent_idle';
  }
  if (
    facts.opponents.some(
      (o) => (facts.paidAgainst.get(o.playerId) ?? 0) >= conditions.pairCapPerDay,
    )
  ) {
    return 'pair_capped';
  }
  return 'eligible';
}
