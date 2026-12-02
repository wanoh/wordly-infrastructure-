import { describe, expect, it } from 'vitest';
import { rankPlayers } from '../src/index.js';

const p = (playerId: string, solved: boolean, attemptsUsed: number, solvedAt: number | null) => ({
  playerId,
  solved,
  attemptsUsed,
  solvedAt,
});

const ranks = (input: ReturnType<typeof p>[]) =>
  rankPlayers(input).map((r) => [r.playerId, r.rank] as const);

describe('rankPlayers (D-06: solved ↓, attempts ↑, server solve time ↑)', () => {
  it('solved beats unsolved regardless of attempts', () => {
    expect(ranks([p('a', false, 2, null), p('b', true, 6, 5000)])).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
  });

  it('fewer attempts wins among solvers', () => {
    expect(ranks([p('a', true, 4, 1000), p('b', true, 3, 9000)])).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
  });

  it('earlier server-received solve time breaks attempt ties', () => {
    expect(ranks([p('a', true, 3, 2000), p('b', true, 3, 1000)])).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
  });

  it('fewer attempts ranks higher among non-solvers', () => {
    expect(ranks([p('a', false, 6, null), p('b', false, 4, null)])).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
  });

  it('full ties share a rank (competition ranking 1,1,3), ordered by playerId', () => {
    expect(ranks([p('c', false, 6, null), p('b', false, 6, null), p('a', true, 2, 100)])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 2],
    ]);
    expect(ranks([p('y', true, 3, 100), p('x', true, 3, 100), p('z', false, 1, null)])).toEqual([
      ['x', 1],
      ['y', 1],
      ['z', 3],
    ]);
  });

  it('tie order is by playerId whatever the input order', () => {
    const tied = [p('m', false, 6, null), p('n', false, 6, null), p('o', false, 6, null)];
    const expected = [
      ['m', 1],
      ['n', 1],
      ['o', 1],
    ];
    expect(ranks(tied)).toEqual(expected);
    expect(ranks([...tied].reverse())).toEqual(expected);
  });

  it('handles empty and single inputs', () => {
    expect(rankPlayers([])).toEqual([]);
    expect(ranks([p('a', false, 0, null)])).toEqual([['a', 1]]);
  });

  it('does not mutate its input', () => {
    const input = [p('b', true, 3, 1), p('a', true, 2, 1)];
    rankPlayers(input);
    expect(input.map((x) => x.playerId)).toEqual(['b', 'a']);
  });

  it('rejects duplicate player ids', () => {
    expect(() => rankPlayers([p('a', true, 3, 1), p('a', true, 3, 1)])).toThrow(RangeError);
  });

  it.each([
    p('a', true, 3, null),
    p('a', false, 3, 1000),
    p('a', true, -1, 1000),
    p('a', true, 1.5, 1000),
  ])('rejects inconsistent input %j', (bad) => {
    expect(() => rankPlayers([bad])).toThrow(RangeError);
  });
});
