/** A player's finished state, as ranked at the end of a match. */
export interface RankInput {
  playerId: string;
  /** `active` and `disconnected` never reach ranking: they are settled to `failed` first. */
  status: 'solved' | 'failed' | 'forfeited';
  attempts: number;
  /** Server-received time of the solving guess. */
  solvedAt: Date | null;
}

export type Ranked<T extends RankInput> = T & { rank: number };

/**
 * D-06 ranking key: solved ↓, attempts ↑, server-received solve time ↑. Attempts and time
 * only order solvers: everyone who did not solve shares the next rank, and players who
 * forfeited (left or stayed away past the grace) come after them. Exact ties share a rank
 * and the next rank is skipped (1, 1, 3).
 */
export function rankPlayers<T extends RankInput>(players: readonly T[]): Ranked<T>[] {
  const tier = (p: RankInput) => (p.status === 'solved' ? 0 : p.status === 'failed' ? 1 : 2);
  const key = (p: RankInput): [number, number, number] =>
    p.status === 'solved'
      ? [0, p.attempts, p.solvedAt?.getTime() ?? Number.MAX_SAFE_INTEGER]
      : [tier(p), 0, 0];
  const compare = (a: RankInput, b: RankInput) => {
    const [ka, kb] = [key(a), key(b)];
    for (let i = 0; i < ka.length; i++) {
      const d = (ka[i] ?? 0) - (kb[i] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  };
  const sorted = [...players].sort(compare);
  const out: Ranked<T>[] = [];
  sorted.forEach((p, i) => {
    const prev = out[i - 1];
    const prevInput = sorted[i - 1];
    const rank =
      prev !== undefined && prevInput !== undefined && compare(prevInput, p) === 0
        ? prev.rank
        : i + 1;
    out.push({ ...p, rank });
  });
  return out;
}
