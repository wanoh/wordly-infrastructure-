import { describe, expect, it } from 'vitest';
import { REWARD_RULE_SEEDS } from '../src/db/seeds/rewards.ts';
import {
  dailyEligible,
  isoWeekOf,
  matchVerdict,
  parseConditions,
  periodOf,
  periodSlot,
  type RewardConditions,
} from '../src/modules/economy/reward-rules.ts';

const parsed = (value: unknown): RewardConditions => {
  const c = parseConditions(value);
  if (c === null) throw new Error('invalid conditions');
  return c;
};

describe('seeds', () => {
  it('every seeded rule has valid conditions and a capped period', () => {
    for (const rule of REWARD_RULE_SEEDS) {
      expect(parseConditions(rule.conditions), rule.key).not.toBeNull();
      expect(rule.capPerPeriod).toBeGreaterThanOrEqual(1);
    }
    expect(REWARD_RULE_SEEDS.map((r) => r.key).sort()).toEqual([
      'daily_complete',
      'h2h_win',
      'streak_3',
      'streak_30',
      'streak_7',
    ]);
  });
});

describe('periods', () => {
  it.each([
    ['2026-01-01', '2026-W01'], // a Thursday
    ['2025-12-29', '2026-W01'], // Monday of the week with 1 Jan 2026
    ['2026-12-31', '2026-W53'],
    ['2027-01-01', '2026-W53'],
    ['2027-01-04', '2027-W01'],
    ['2024-12-30', '2025-W01'],
  ])('ISO week of %s is %s', (date, week) => {
    expect(isoWeekOf(date)).toBe(week);
  });

  it('maps a puzzle date to its period and slots', () => {
    expect(periodOf('day', '2026-12-25')).toBe('2026-12-25');
    expect(periodOf('week', '2026-12-25')).toBe('2026-W52');
    expect(periodOf('lifetime', '2026-12-25')).toBe('lifetime');
    expect(periodSlot('2026-12-25', 2)).toBe('2026-12-25#2');
    expect(() => isoWeekOf('25/12/2026')).toThrow();
  });
});

describe('conditions', () => {
  it('rejects unknown triggers and fields, and fills defaults', () => {
    expect(parseConditions({ trigger: 'nope' })).toBeNull();
    expect(parseConditions({ trigger: 'daily_streak' })).toBeNull();
    expect(parseConditions({ trigger: 'daily_completed', extra: 1 })).toBeNull();
    expect(parseConditions({ trigger: 'match_won' })).toEqual({
      trigger: 'match_won',
      pairCapPerDay: 1,
      minMatchSeconds: 20,
      opponentMinGuesses: 1,
    });
  });

  it('daily completion and streak milestones', () => {
    const complete = parsed({ trigger: 'daily_completed' });
    const wonOnly = parsed({ trigger: 'daily_completed', wonOnly: true });
    const streak3 = parsed({ trigger: 'daily_streak', streak: 3 });
    expect(dailyEligible(complete, { status: 'lost', streak: 0 })).toBe(true);
    expect(dailyEligible(wonOnly, { status: 'lost', streak: 0 })).toBe(false);
    expect(dailyEligible(streak3, { status: 'won', streak: 3 })).toBe(true);
    expect(dailyEligible(streak3, { status: 'won', streak: 4 })).toBe(false);
    expect(dailyEligible(parsed({ trigger: 'match_won' }), { status: 'won', streak: 3 })).toBe(
      false,
    );
  });
});

describe('matchVerdict (L9)', () => {
  const rule = parsed({ trigger: 'match_won' });
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, s));
  const base = {
    startedAt: at(0),
    endedAt: at(30),
    opponents: [{ playerId: 'b', attemptsUsed: 2 }],
    paidAgainst: new Map<string, number>(),
  };

  it('pays a real win', () => {
    expect(matchVerdict(rule, base)).toBe('eligible');
  });

  it.each([
    ['too_short', { endedAt: at(19) }],
    ['opponent_idle', { opponents: [{ playerId: 'b', attemptsUsed: 0 }] }],
    ['opponent_idle', { opponents: [] }],
    ['pair_capped', { paidAgainst: new Map([['b', 1]]) }],
  ] as const)('%s', (verdict, change) => {
    expect(matchVerdict(rule, { ...base, ...change })).toBe(verdict);
  });

  it('exactly the minimum length counts; other rules do not apply', () => {
    expect(matchVerdict(rule, { ...base, endedAt: at(20) })).toBe('eligible');
    expect(matchVerdict(parsed({ trigger: 'daily_completed' }), base)).toBe('not_a_match_rule');
  });
});
