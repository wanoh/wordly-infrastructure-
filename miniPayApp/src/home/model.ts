import type {
  GameSessionView,
  LimitUsageView,
  RecentResult,
  TodayChallengeResponse,
} from '@wordplay/schemas';
import { fill } from '@wordplay/ui';

/**
 * What the home cards show, worked out from server responses only (CLAUDE.md rule 1):
 * the device never decides whether a puzzle was played or how many are left.
 */

export type DailyCard =
  | { kind: 'play' }
  | { kind: 'continue'; attemptsUsed: number; maxAttempts: number }
  | { kind: 'done'; nextResetAt: string; outcome: RecentResult | undefined };

export type PracticeCard =
  | { kind: 'start' }
  | { kind: 'continue'; attemptsUsed: number; maxAttempts: number }
  | { kind: 'left'; left: number }
  | { kind: 'unlimited' }
  | { kind: 'limit'; resetsAt: string };

const progress = (s: GameSessionView) => ({
  attemptsUsed: s.maxAttempts - s.attemptsLeft,
  maxAttempts: s.maxAttempts,
});

/** Today's finished daily for `gameId` in the recent list, if it is there. */
export function todaysDaily(
  recent: readonly RecentResult[],
  gameId: string,
  puzzleDate: string,
): RecentResult | undefined {
  return recent.find(
    (r) => r.mode === 'daily' && r.gameId === gameId && r.puzzleDate === puzzleDate,
  );
}

export function dailyCard(
  today: TodayChallengeResponse,
  active: readonly GameSessionView[],
  recent: readonly RecentResult[],
  gameId: string,
): DailyCard {
  if (today.played) {
    return {
      kind: 'done',
      nextResetAt: today.nextResetAt,
      outcome: todaysDaily(recent, gameId, today.puzzleDate),
    };
  }
  const open = active.find(
    (s) => s.mode === 'daily' && s.gameId === gameId && s.puzzleDate === today.puzzleDate,
  );
  return open ? { kind: 'continue', ...progress(open) } : { kind: 'play' };
}

export function practiceCard(
  usage: LimitUsageView | undefined,
  active: readonly GameSessionView[],
  gameId: string,
): PracticeCard {
  // Resuming an open puzzle uses no allowance, so it wins over the limit.
  const open = active.find((s) => s.mode === 'practice' && s.gameId === gameId);
  if (open) return { kind: 'continue', ...progress(open) };
  if (usage === undefined) return { kind: 'start' };
  if (usage.limit === null) return { kind: 'unlimited' };
  const left = usage.limit - usage.used;
  return left > 0 ? { kind: 'left', left } : { kind: 'limit', resetsAt: usage.resetsAt };
}

export interface RecentLabels {
  daily: string;
  practice: string;
  won: string;
  lost: string;
  expired: string;
  abandoned: string;
}

/**
 * One "recent results" row. A daily is labelled with its puzzle date (a calendar date, so
 * it is formatted in UTC to stay put); practice with the day it ended, in `timeZone`.
 */
export function recentLine(
  r: RecentResult,
  labels: RecentLabels,
  locale: string,
  timeZone: string,
): { title: string; outcome: string; won: boolean } {
  const day = (iso: string, zone: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: zone }).format(
      new Date(iso),
    );
  const title =
    r.mode === 'daily' && r.puzzleDate !== undefined
      ? fill(labels.daily, { date: day(`${r.puzzleDate}T12:00:00Z`, 'UTC') })
      : fill(labels.practice, { date: day(r.endedAt, timeZone) });
  const outcome =
    r.status === 'won'
      ? fill(labels.won, { n: r.attemptsUsed, max: r.maxAttempts })
      : labels[r.status];
  return { title, outcome, won: r.status === 'won' };
}
