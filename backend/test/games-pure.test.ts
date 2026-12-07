import { describe, expect, it } from 'vitest';
import { addDays, nextResetAt, puzzleDateFor } from '../src/modules/games/daily-time.ts';
import { canonicalChecksum, parseWordList } from '../src/modules/games/word-list.ts';
import { cryptoShuffle, planSchedule } from '../src/modules/games/schedule-plan.ts';

describe('daily time (D-07)', () => {
  it('UTC: date flips at 00:00Z and the next reset is the coming midnight', () => {
    const t = new Date('2026-12-07T23:59:59.999Z');
    expect(puzzleDateFor(t, 'UTC')).toBe('2026-12-07');
    expect(nextResetAt(t, 'UTC').toISOString()).toBe('2026-12-08T00:00:00.000Z');
    const u = new Date('2026-12-08T00:00:00.000Z');
    expect(puzzleDateFor(u, 'UTC')).toBe('2026-12-08');
    expect(nextResetAt(u, 'UTC').toISOString()).toBe('2026-12-09T00:00:00.000Z');
  });

  it('fixed offset zone (Africa/Nairobi, UTC+3)', () => {
    const t = new Date('2026-12-07T21:30:00Z'); // 00:30 on the 8th in Nairobi
    expect(puzzleDateFor(t, 'Africa/Nairobi')).toBe('2026-12-08');
    expect(nextResetAt(t, 'Africa/Nairobi').toISOString()).toBe('2026-12-08T21:00:00.000Z');
  });

  it('DST zone: the reset lands on local midnight across a DST change', () => {
    // America/New_York leaves DST on 2026-11-01 at 02:00 local.
    const t = new Date('2026-10-31T12:00:00Z');
    expect(puzzleDateFor(t, 'America/New_York')).toBe('2026-10-31');
    expect(nextResetAt(t, 'America/New_York').toISOString()).toBe('2026-11-01T04:00:00.000Z');
    const u = new Date('2026-11-01T12:00:00Z');
    expect(nextResetAt(u, 'America/New_York').toISOString()).toBe('2026-11-02T05:00:00.000Z');
  });

  it('addDays handles month and leap-year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('2026-12-07', -365)).toBe('2025-12-07');
  });
});

describe('parseWordList', () => {
  it('normalizes, skips blanks and comments, sorts and reports problems by line', () => {
    const result = parseWordList(
      ['# header', 'crane', '  Slate ', '', 'CRANE', 'toolong', 'ab1de', 'naïve', 'ﬁxed'].join(
        '\n',
      ),
      { wordLength: 5, language: 'en' },
    );
    expect(result.words).toEqual(['CRANE', 'SLATE']);
    expect(result.problems).toEqual([
      { line: 5, reason: 'duplicate' },
      { line: 6, reason: 'INVALID_GUESS_LENGTH' },
      { line: 7, reason: 'VALIDATION_FAILED' },
      { line: 8, reason: 'VALIDATION_FAILED' },
      { line: 9, reason: 'VALIDATION_FAILED' },
    ]);
  });

  it('accepts CRLF files and a BOM', () => {
    expect(
      parseWordList('\uFEFFcrane\r\nslate\r\n', { wordLength: 5, language: 'en' }).words,
    ).toEqual(['CRANE', 'SLATE']);
  });

  it('checksum is over the canonical list, independent of order and formatting', () => {
    const a = canonicalChecksum(['SLATE', 'CRANE']);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalChecksum(['CRANE', 'SLATE'])).toBe(a);
    expect(canonicalChecksum(['CRANE', 'SLATF'])).not.toBe(a);
  });
});

describe('schedule planning', () => {
  const dates = (n: number) => Array.from({ length: n }, (_, i) => addDays('2027-01-01', i));

  it('assigns each missing date a distinct, non-excluded candidate', () => {
    const candidates = Array.from({ length: 50 }, (_, i) => `W${String(i).padStart(4, '0')}`);
    const excluded = new Set(candidates.slice(0, 10));
    const plan = planSchedule({ dates: dates(40), candidates, excluded });
    expect(plan).toHaveLength(40);
    expect(new Set(plan.map((p) => p.word)).size).toBe(40);
    expect(plan.every((p) => !excluded.has(p.word))).toBe(true);
    expect(plan.map((p) => p.date)).toEqual(dates(40));
  });

  it('refuses when there are fewer eligible words than dates', () => {
    expect(() =>
      planSchedule({
        dates: dates(5),
        candidates: ['A', 'B', 'C', 'D', 'E'],
        excluded: new Set(['A']),
      }),
    ).toThrow(/4 eligible answer words for 5 dates/);
  });

  it('cryptoShuffle is a permutation and not the identity (statistically)', () => {
    const input = Array.from({ length: 100 }, (_, i) => i);
    const shuffled = cryptoShuffle(input);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(input);
    expect(shuffled).not.toEqual(input);
    expect(input[0]).toBe(0); // input not mutated
  });

  it('first position is roughly uniform over many runs', () => {
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) {
      const first = cryptoShuffle([0, 1, 2, 3])[0] ?? 0;
      counts[first] = (counts[first] ?? 0) + 1;
    }
    for (const c of counts) expect(c).toBeGreaterThan(850);
  });
});
