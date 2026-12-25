import { describe, expect, it } from 'vitest';
import { rankPlayers, type RankInput } from '../src/modules/matches/ranking.ts';

const at = (s: number) => new Date(Date.UTC(2030, 0, 1, 12, 0, s));
const solved = (id: string, attempts: number, second: number): RankInput => ({
  playerId: id,
  status: 'solved',
  attempts,
  solvedAt: at(second),
});
const other = (id: string, status: RankInput['status'], attempts: number): RankInput => ({
  playerId: id,
  status,
  attempts,
  solvedAt: null,
});
const ranks = (input: RankInput[]) =>
  Object.fromEntries(rankPlayers(input).map((r) => [r.playerId, r.rank]));

describe('rankPlayers (D-06: solved ↓, attempts ↑, server solve time ↑)', () => {
  it('puts solvers first, fewer attempts first, then earlier solve', () => {
    expect(
      ranks([
        solved('slow', 3, 50),
        solved('fast', 3, 10),
        solved('few', 2, 90),
        other('x', 'failed', 6),
      ]),
    ).toEqual({ few: 1, fast: 2, slow: 3, x: 4 });
  });

  it('shares a rank on an exact tie and skips the next (1, 1, 3)', () => {
    expect(ranks([solved('a', 4, 20), solved('b', 4, 20), other('c', 'failed', 6)])).toEqual({
      a: 1,
      b: 1,
      c: 3,
    });
  });

  it('ranks every non-solver equally, whatever their attempts', () => {
    expect(ranks([other('a', 'failed', 6), other('b', 'failed', 2)])).toEqual({ a: 1, b: 1 });
  });

  it('ranks forfeits below players who played to the end', () => {
    expect(
      ranks([other('quit', 'forfeited', 1), other('lost', 'failed', 6), solved('won', 5, 30)]),
    ).toEqual({ won: 1, lost: 2, quit: 3 });
  });

  it('keeps the input entries and orders the output by rank', () => {
    const out = rankPlayers([other('b', 'failed', 6), solved('a', 1, 1)]);
    expect(out.map((r) => r.playerId)).toEqual(['a', 'b']);
    expect(out[0]).toMatchObject({ status: 'solved', attempts: 1 });
  });
});
