import { eq } from 'drizzle-orm';
import { keccak256, toHex } from 'viem';
import type { Database } from '../../infra/db.ts';
import type { AchievementRule } from '../../modules/achievements/rules.ts';
import { achievementRules, achievements, cosmeticItems } from '../schema/index.ts';

export interface AchievementSeed {
  key: string;
  name: string;
  description: string;
  icon: string;
  onchainEligible: boolean;
  repeatable: boolean;
  period: 'none' | 'season' | 'month';
  rule: AchievementRule;
  cosmeticSku: string | null;
  sort: number;
}

/**
 * Launch catalogue (PO decision 2026-12-31: the starter set, one-time, all publishable,
 * no gems). Names, descriptions and icons are placeholders for the PO to confirm.
 */
export const STARTER_ACHIEVEMENTS: readonly AchievementSeed[] = [
  {
    key: 'first_win',
    name: 'First win',
    description: 'Win your first daily puzzle',
    icon: '/achievements/first-win.svg',
    onchainEligible: true,
    repeatable: false,
    period: 'none',
    rule: { trigger: 'daily_wins', wins: 1 },
    cosmeticSku: 'badge.first_win',
    sort: 10,
  },
  {
    key: 'streak_7',
    name: 'Week streak',
    description: 'Win the daily puzzle 7 days in a row',
    icon: '/achievements/streak-7.svg',
    onchainEligible: true,
    repeatable: false,
    period: 'none',
    rule: { trigger: 'daily_streak', streak: 7 },
    cosmeticSku: null,
    sort: 20,
  },
  {
    key: 'streak_30',
    name: 'Month streak',
    description: 'Win the daily puzzle 30 days in a row',
    icon: '/achievements/streak-30.svg',
    onchainEligible: true,
    repeatable: false,
    period: 'none',
    rule: { trigger: 'daily_streak', streak: 30 },
    cosmeticSku: null,
    sort: 30,
  },
  {
    key: 'first_h2h_win',
    name: 'First duel won',
    description: 'Win your first head-to-head match',
    icon: '/achievements/first-h2h-win.svg',
    onchainEligible: true,
    repeatable: false,
    period: 'none',
    rule: { trigger: 'h2h_wins', wins: 1 },
    cosmeticSku: null,
    sort: 40,
  },
  {
    key: 'h2h_wins_10',
    name: 'Duelist',
    description: 'Win 10 head-to-head matches',
    icon: '/achievements/h2h-wins-10.svg',
    onchainEligible: true,
    repeatable: false,
    period: 'none',
    rule: { trigger: 'h2h_wins', wins: 10 },
    cosmeticSku: null,
    sort: 50,
  },
];

/** The registry's bytes32 id for an achievement: keccak256 of its key (UTF-8). */
export function onchainIdOf(key: string): Buffer {
  return Buffer.from(keccak256(toHex(key)).slice(2), 'hex');
}

/**
 * Insert-only (like cosmetics): an existing achievement keeps its row, and gets rule
 * version 1 only if it has no rule yet. Changing a rule = a new version, never an edit.
 * Run after the cosmetics seed (an award's cosmetic is looked up by SKU).
 */
export async function seedAchievements(
  db: Database,
  seeds: readonly AchievementSeed[] = STARTER_ACHIEVEMENTS,
): Promise<number> {
  let created = 0;
  await db.transaction(async (tx) => {
    for (const seed of seeds) {
      let cosmeticItemId: string | null = null;
      if (seed.cosmeticSku !== null) {
        const [item] = await tx
          .select({ id: cosmeticItems.id })
          .from(cosmeticItems)
          .where(eq(cosmeticItems.sku, seed.cosmeticSku));
        if (item === undefined)
          throw new Error(`cosmetic ${seed.cosmeticSku} missing: seed cosmetics first`);
        cosmeticItemId = item.id;
      }
      const inserted = await tx
        .insert(achievements)
        .values({
          key: seed.key,
          name: seed.name,
          description: seed.description,
          icon: seed.icon,
          onchainEligible: seed.onchainEligible,
          onchainId: onchainIdOf(seed.key),
          repeatable: seed.repeatable,
          period: seed.period,
          cosmeticItemId,
          sort: seed.sort,
        })
        .onConflictDoNothing({ target: achievements.key })
        .returning({ id: achievements.id });
      created += inserted.length;
      const [row] = await tx
        .select({ id: achievements.id })
        .from(achievements)
        .where(eq(achievements.key, seed.key));
      if (row === undefined) throw new Error(`achievement ${seed.key} missing after insert`);
      const [rule] = await tx
        .select({ id: achievementRules.id })
        .from(achievementRules)
        .where(eq(achievementRules.achievementId, row.id));
      if (rule === undefined) {
        await tx
          .insert(achievementRules)
          .values({ achievementId: row.id, version: 1, rule: seed.rule });
      }
    }
  });
  return created;
}
