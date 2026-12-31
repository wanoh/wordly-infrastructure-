import { describe, expect, it } from 'vitest';
import {
  AchievementRule,
  eligibleFrom,
  qualifiesAsH2hWin,
  ruleMet,
} from '../src/modules/achievements/rules.ts';
import { STARTER_ACHIEVEMENTS } from '../src/db/seeds/achievements.ts';

describe('achievement rules (M7-4)', () => {
  it('parses the three triggers and rejects anything else', () => {
    expect(AchievementRule.parse({ trigger: 'daily_wins', wins: 1 })).toEqual({
      trigger: 'daily_wins',
      wins: 1,
    });
    expect(() => AchievementRule.parse({ trigger: 'daily_streak', streak: 1 })).toThrow();
    expect(() => AchievementRule.parse({ trigger: 'gems_spent', amount: 5 })).toThrow();
  });

  it('meets thresholds as "at least", only on the matching event', () => {
    const won = { kind: 'daily_won' as const, dailyWins: 3, streak: 7 };
    expect(ruleMet({ trigger: 'daily_wins', wins: 1 }, won)).toBe(true);
    expect(ruleMet({ trigger: 'daily_wins', wins: 4 }, won)).toBe(false);
    expect(ruleMet({ trigger: 'daily_streak', streak: 7 }, won)).toBe(true);
    expect(ruleMet({ trigger: 'daily_streak', streak: 30 }, won)).toBe(false);
    expect(ruleMet({ trigger: 'h2h_wins', wins: 1 }, won)).toBe(false);
    const h2h = { kind: 'h2h_won' as const, h2hWins: 10 };
    expect(ruleMet({ trigger: 'h2h_wins', wins: 10 }, h2h)).toBe(true);
    expect(ruleMet({ trigger: 'daily_wins', wins: 1 }, h2h)).toBe(false);
  });

  it('counts a head-to-head win only against an opponent who guessed', () => {
    const winner = { rank: 1, status: 'solved' };
    expect(qualifiesAsH2hWin(winner, [{ attemptsUsed: 2 }])).toBe(true);
    expect(qualifiesAsH2hWin(winner, [{ attemptsUsed: 0 }])).toBe(false);
    expect(qualifiesAsH2hWin({ rank: 1, status: 'failed' }, [{ attemptsUsed: 3 }])).toBe(false);
    expect(qualifiesAsH2hWin({ rank: 2, status: 'solved' }, [{ attemptsUsed: 3 }])).toBe(false);
  });

  it('becomes eligible by age after N days', () => {
    expect(eligibleFrom(new Date('2026-12-01T10:00:00Z'), 7).toISOString()).toBe(
      '2026-12-08T10:00:00.000Z',
    );
  });

  it('seeds the PO starter set with valid rules', () => {
    expect(STARTER_ACHIEVEMENTS.map((a) => a.key)).toEqual([
      'first_win',
      'streak_7',
      'streak_30',
      'first_h2h_win',
      'h2h_wins_10',
    ]);
    for (const a of STARTER_ACHIEVEMENTS) {
      expect(() => AchievementRule.parse(a.rule)).not.toThrow();
      expect(a).toMatchObject({ onchainEligible: true, repeatable: false, period: 'none' });
    }
    expect(STARTER_ACHIEVEMENTS.find((a) => a.key === 'first_win')?.cosmeticSku).toBe(
      'badge.first_win',
    );
  });
});
