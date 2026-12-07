import { describe, expect, it } from 'vitest';
import { practiceExcludedDates, pickPracticeWord } from '../src/modules/games/practice.ts';
import { currentStreakOn, projectStats, type DailyResult } from '../src/modules/games/stats.ts';
import {
  toGameSessionView,
  toGuessResponse,
  toStatsView,
  type SessionRecord,
} from '../src/modules/games/session-view.ts';

const won = (puzzleDate: string, attemptsUsed: number): DailyResult => ({
  puzzleDate,
  won: true,
  attemptsUsed,
});
const lost = (puzzleDate: string): DailyResult => ({ puzzleDate, won: false, attemptsUsed: 6 });

describe('projectStats (daily only, D-07 dates)', () => {
  it('empty history', () => {
    expect(projectStats([], 6)).toEqual({
      played: 0,
      won: 0,
      currentStreak: 0,
      maxStreak: 0,
      guessDistribution: [0, 0, 0, 0, 0, 0],
      lastDailyDate: null,
    });
  });

  it('consecutive wins build a streak; distribution indexes attempts-1', () => {
    const s = projectStats([won('2026-12-01', 3), won('2026-12-02', 4), won('2026-12-03', 3)], 6);
    expect(s).toMatchObject({ played: 3, won: 3, currentStreak: 3, maxStreak: 3 });
    expect(s.guessDistribution).toEqual([0, 0, 2, 1, 0, 0]);
    expect(s.lastDailyDate).toBe('2026-12-03');
  });

  it('a loss resets the current streak but keeps the max', () => {
    const s = projectStats(
      [won('2026-12-01', 1), won('2026-12-02', 2), lost('2026-12-03'), won('2026-12-04', 6)],
      6,
    );
    expect(s).toMatchObject({ played: 4, won: 3, currentStreak: 1, maxStreak: 2 });
    expect(s.guessDistribution).toEqual([1, 1, 0, 0, 0, 1]);
  });

  it('a skipped date breaks the streak, including across month/year ends', () => {
    expect(projectStats([won('2026-12-30', 2), won('2027-01-01', 2)], 6).currentStreak).toBe(1);
    expect(projectStats([won('2026-12-31', 2), won('2027-01-01', 2)], 6).currentStreak).toBe(2);
  });

  it('order of input does not matter', () => {
    const a = [won('2026-12-03', 2), won('2026-12-01', 2), won('2026-12-02', 2)];
    expect(projectStats(a, 6).currentStreak).toBe(3);
  });

  it('refuses attempts outside 1..maxAttempts for a win', () => {
    expect(() => projectStats([won('2026-12-01', 7)], 6)).toThrow(RangeError);
  });
});

describe('currentStreakOn', () => {
  const stats = projectStats([won('2026-12-05', 2), won('2026-12-06', 2)], 6);
  it('alive today and the day after the last win (today not played yet)', () => {
    expect(currentStreakOn(stats, '2026-12-06')).toBe(2);
    expect(currentStreakOn(stats, '2026-12-07')).toBe(2);
  });
  it('broken once a whole puzzle date passes unplayed', () => {
    expect(currentStreakOn(stats, '2026-12-08')).toBe(0);
  });
});

describe('practice word choice (General PRD §7.2)', () => {
  it('excludes yesterday through today+7', () => {
    expect(practiceExcludedDates('2026-12-31')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
      '2027-01-05',
      '2027-01-06',
      '2027-01-07',
    ]);
  });

  it('never picks an excluded word and covers all eligible words', () => {
    const answers = ['CRANE', 'SLATE', 'TRACE', 'BRINE'].map((word, i) => ({
      id: `id-${String(i)}`,
      word,
    }));
    const excluded = new Set(['CRANE', 'TRACE']);
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const pick = pickPracticeWord(answers, excluded);
      expect(pick).toBeDefined();
      if (pick) {
        expect(excluded.has(pick.word)).toBe(false);
        seen.add(pick.word);
      }
    }
    expect([...seen].sort()).toEqual(['BRINE', 'SLATE']);
  });

  it('returns undefined when nothing is eligible', () => {
    expect(pickPracticeWord([{ id: 'a', word: 'CRANE' }], new Set(['CRANE']))).toBeUndefined();
    expect(pickPracticeWord<{ id: string; word: string }>([], new Set())).toBeUndefined();
  });
});

describe('DTO mappers never leak the answer before the end (acceptance 3)', () => {
  const ANSWER = 'QUERY';
  const base: SessionRecord = {
    id: '0190f4a2-5d1e-7c3b-8a9f-0123456789ab',
    gameId: 'classic5',
    mode: 'daily',
    language: 'en',
    puzzleDate: '2026-12-07',
    wordLength: 5,
    maxAttempts: 6,
    status: 'active',
    attemptsUsed: 1,
    startedAt: new Date('2026-12-07T10:00:00Z'),
    endedAt: null,
    expiresAt: new Date('2026-12-08T00:00:00Z'),
  };
  const guessRows = [{ attemptNo: 1, guess: 'CRANE', feedback: 'AAAAP' }];

  it('active session view has no answer anywhere in its JSON', () => {
    const view = toGameSessionView(base, guessRows, ANSWER);
    expect(view).not.toHaveProperty('answer');
    expect(JSON.stringify(view)).not.toContain(ANSWER);
    expect(view.attemptsLeft).toBe(5);
  });

  it.each(['won', 'lost', 'expired', 'abandoned'] as const)(
    '%s session view reveals it',
    (status) => {
      const view = toGameSessionView(
        { ...base, status, endedAt: new Date('2026-12-07T10:05:00Z') },
        guessRows,
        ANSWER,
      );
      expect(view.answer).toBe(ANSWER);
    },
  );

  it('guess response reveals the answer only when the session ended', () => {
    const active = toGuessResponse(
      { attemptNo: 1, feedback: 'AAAAP' },
      { status: 'active', attemptsUsed: 1, maxAttempts: 6 },
      ANSWER,
    );
    expect(JSON.stringify(active)).not.toContain(ANSWER);
    const ended = toGuessResponse(
      { attemptNo: 6, feedback: 'AAAAP' },
      { status: 'lost', attemptsUsed: 6, maxAttempts: 6 },
      ANSWER,
    );
    expect(ended.answer).toBe(ANSWER);
    expect(ended.attemptsLeft).toBe(0);
  });
});

describe('toStatsView', () => {
  const projection = projectStats([won('2026-12-06', 2)], 6);
  it('basic hides the distribution; advanced shows it', () => {
    const basic = toStatsView('classic5', projection, 'basic', '2026-12-07');
    expect(basic).not.toHaveProperty('guessDistribution');
    expect(basic).toMatchObject({ played: 1, won: 1, currentStreak: 1, maxStreak: 1 });
    expect(toStatsView('classic5', projection, 'advanced', '2026-12-07').guessDistribution).toEqual(
      [0, 1, 0, 0, 0, 0],
    );
  });
  it('applies streak decay at read time', () => {
    expect(toStatsView('classic5', projection, 'basic', '2026-12-09').currentStreak).toBe(0);
  });
});
