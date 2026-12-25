import type { Database } from '../../infra/db.ts';
import { rewardRules } from '../schema/index.ts';

/**
 * Earn rules (Implementation Plan M5-2: daily completion, streak 3/7/30, capped H2H win).
 * The amounts and caps are placeholders until the PO confirms them (DECISIONS_LOG M5-2);
 * they are data, so changing them needs no deploy. Insert-only: re-seeding never
 * overwrites a rule that was edited since.
 */
export const REWARD_RULE_SEEDS: (typeof rewardRules.$inferInsert)[] = [
  {
    key: 'daily_complete',
    gems: 10n,
    bucket: 'earned',
    period: 'day',
    capPerPeriod: 1,
    conditions: { trigger: 'daily_completed', wonOnly: false },
  },
  {
    key: 'streak_3',
    gems: 15n,
    bucket: 'earned',
    period: 'day',
    capPerPeriod: 1,
    conditions: { trigger: 'daily_streak', streak: 3 },
  },
  {
    key: 'streak_7',
    gems: 40n,
    bucket: 'earned',
    period: 'day',
    capPerPeriod: 1,
    conditions: { trigger: 'daily_streak', streak: 7 },
  },
  {
    key: 'streak_30',
    gems: 200n,
    bucket: 'earned',
    period: 'day',
    capPerPeriod: 1,
    conditions: { trigger: 'daily_streak', streak: 30 },
  },
  {
    key: 'h2h_win',
    gems: 5n,
    bucket: 'earned',
    period: 'day',
    capPerPeriod: 5,
    conditions: {
      trigger: 'match_won',
      pairCapPerDay: 1,
      minMatchSeconds: 20,
      opponentMinGuesses: 1,
    },
  },
];

/** Returns how many rules were new. */
export async function seedRewards(db: Database): Promise<number> {
  const inserted = await db
    .insert(rewardRules)
    .values(REWARD_RULE_SEEDS)
    .onConflictDoNothing({ target: rewardRules.key })
    .returning({ id: rewardRules.id });
  return inserted.length;
}
