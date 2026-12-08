import type {
  GameSessionView,
  LimitUsageView,
  RecentResult,
  TodayChallengeResponse,
} from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { dailyCard, practiceCard, recentLine, todaysDaily } from '../src/home/model';

const TODAY: TodayChallengeResponse = {
  challengeId: '0190a5c4-0000-7000-8000-0000000000c1',
  puzzleDate: '2026-12-08',
  wordLength: 5,
  maxAttempts: 6,
  nextResetAt: '2026-12-09T00:00:00.000Z',
  played: false,
};

const session = (over: Partial<GameSessionView>): GameSessionView => ({
  id: '0190a5c4-0000-7000-8000-000000000001',
  gameId: 'classic5',
  mode: 'daily',
  language: 'en',
  puzzleDate: '2026-12-08',
  wordLength: 5,
  maxAttempts: 6,
  status: 'active',
  guesses: [],
  attemptsLeft: 4,
  startedAt: '2026-12-08T08:00:00.000Z',
  ...over,
});

const result = (over: Partial<RecentResult>): RecentResult => ({
  id: '0190a5c4-0000-7000-8000-000000000002',
  gameId: 'classic5',
  mode: 'daily',
  puzzleDate: '2026-12-08',
  status: 'won',
  attemptsUsed: 3,
  maxAttempts: 6,
  endedAt: '2026-12-08T09:00:00.000Z',
  ...over,
});

describe('dailyCard', () => {
  it('not started → play', () => {
    expect(dailyCard(TODAY, [], [], 'classic5')).toEqual({ kind: 'play' });
  });

  it("today's open session → continue with attempts used", () => {
    expect(dailyCard(TODAY, [session({})], [], 'classic5')).toEqual({
      kind: 'continue',
      attemptsUsed: 2,
      maxAttempts: 6,
    });
  });

  it("ignores another game's or yesterday's open session, and practice", () => {
    const others = [
      session({ gameId: 'other' }),
      session({ puzzleDate: '2026-12-07' }),
      session({ mode: 'practice' }),
    ];
    expect(dailyCard(TODAY, others, [], 'classic5')).toEqual({ kind: 'play' });
  });

  it("played → done, with today's outcome when the recent list has it", () => {
    const played = { ...TODAY, played: true };
    expect(dailyCard(played, [], [result({})], 'classic5')).toEqual({
      kind: 'done',
      nextResetAt: TODAY.nextResetAt,
      outcome: result({}),
    });
    expect(dailyCard(played, [], [result({ puzzleDate: '2026-12-07' })], 'classic5')).toEqual({
      kind: 'done',
      nextResetAt: TODAY.nextResetAt,
      outcome: undefined,
    });
  });

  it('the server flag wins over a stale open session', () => {
    expect(dailyCard({ ...TODAY, played: true }, [session({})], [], 'classic5').kind).toBe('done');
  });
});

describe('todaysDaily', () => {
  it('matches game, mode and puzzle date', () => {
    const list = [
      result({ mode: 'practice', puzzleDate: undefined }),
      result({ gameId: 'other' }),
      result({ id: '0190a5c4-0000-7000-8000-000000000003' }),
    ];
    expect(todaysDaily(list, 'classic5', '2026-12-08')?.id).toBe(
      '0190a5c4-0000-7000-8000-000000000003',
    );
    expect(todaysDaily(list, 'classic5', '2026-12-09')).toBeUndefined();
  });
});

describe('practiceCard', () => {
  const usage = (used: number, limit: number | null): LimitUsageView => ({
    used,
    limit,
    resetsAt: '2026-12-09T00:00:00.000Z',
  });

  it('an open practice puzzle → continue (costs nothing, even at the limit)', () => {
    expect(practiceCard(usage(10, 10), [session({ mode: 'practice' })], 'classic5')).toEqual({
      kind: 'continue',
      attemptsUsed: 2,
      maxAttempts: 6,
    });
  });

  it('puzzles left, unlimited, and the limit reached', () => {
    expect(practiceCard(usage(3, 10), [], 'classic5')).toEqual({ kind: 'left', left: 7 });
    expect(practiceCard(usage(4, null), [], 'classic5')).toEqual({ kind: 'unlimited' });
    expect(practiceCard(usage(10, 10), [], 'classic5')).toEqual({
      kind: 'limit',
      resetsAt: '2026-12-09T00:00:00.000Z',
    });
    expect(practiceCard(usage(12, 10), [], 'classic5').kind).toBe('limit');
  });

  it('usage not loaded yet → plain start', () => {
    expect(practiceCard(undefined, [], 'classic5')).toEqual({ kind: 'start' });
  });
});

describe('recentLine', () => {
  const labels = {
    daily: 'Daily · {date}',
    practice: 'Practice · {date}',
    won: 'Solved in {n}/{max}',
    lost: 'Out of guesses',
    expired: 'Missed',
    abandoned: 'Not finished',
  };

  it('daily rows use the puzzle date; practice rows the end time in the local zone', () => {
    expect(recentLine(result({}), labels, 'en', 'UTC')).toEqual({
      title: 'Daily · Dec 8',
      outcome: 'Solved in 3/6',
      won: true,
    });
    const practice = result({
      mode: 'practice',
      puzzleDate: undefined,
      status: 'lost',
      endedAt: '2026-12-08T23:30:00.000Z',
    });
    expect(recentLine(practice, labels, 'en', 'UTC').title).toBe('Practice · Dec 8');
    expect(recentLine(practice, labels, 'en', 'Africa/Nairobi')).toEqual({
      title: 'Practice · Dec 9',
      outcome: 'Out of guesses',
      won: false,
    });
  });

  it('a daily puzzle date does not shift with the time zone', () => {
    expect(recentLine(result({}), labels, 'en', 'America/Los_Angeles').title).toBe('Daily · Dec 8');
  });

  it('expired and abandoned', () => {
    expect(recentLine(result({ status: 'expired' }), labels, 'en', 'UTC').outcome).toBe('Missed');
    expect(recentLine(result({ status: 'abandoned' }), labels, 'en', 'UTC').outcome).toBe(
      'Not finished',
    );
  });
});
