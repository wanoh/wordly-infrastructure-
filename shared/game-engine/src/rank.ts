export interface RankInput<Id extends string = string> {
  readonly playerId: Id;
  readonly solved: boolean;
  readonly attemptsUsed: number;
  /** Server-received solve time (epoch ms). Required iff solved. */
  readonly solvedAt: number | null;
}

export type Ranked<T extends RankInput> = T & { readonly rank: number };

function compare(a: RankInput, b: RankInput): number {
  if (a.solved !== b.solved) return a.solved ? -1 : 1;
  if (a.attemptsUsed !== b.attemptsUsed) return a.attemptsUsed - b.attemptsUsed;
  return (a.solvedAt ?? 0) - (b.solvedAt ?? 0);
}

function validate(p: RankInput): void {
  if (!Number.isInteger(p.attemptsUsed) || p.attemptsUsed < 0) {
    throw new RangeError(`rankPlayers: invalid attemptsUsed for ${p.playerId}`);
  }
  if (p.solved !== (p.solvedAt !== null)) {
    throw new RangeError(`rankPlayers: solvedAt must be set iff solved (${p.playerId})`);
  }
}

/**
 * Head-to-head ranking (General PRD §7.3, D-06): solved ↓, attempts ↑, solve time ↑.
 * Players equal on every key share a rank (standard competition ranking: 1, 1, 3).
 * Output is ordered by rank, then playerId, so it is deterministic.
 */
export function rankPlayers<T extends RankInput>(players: readonly T[]): Ranked<T>[] {
  players.forEach(validate);
  if (new Set(players.map((p) => p.playerId)).size !== players.length) {
    throw new RangeError('rankPlayers: duplicate playerId');
  }
  // playerIds are unique, so the tie-break never returns 0.
  const sorted = [...players].sort((a, b) => compare(a, b) || (a.playerId < b.playerId ? -1 : 1));
  const ranked: Ranked<T>[] = [];
  sorted.forEach((player, index) => {
    const prev = ranked[index - 1];
    const rank = prev !== undefined && compare(prev, player) === 0 ? prev.rank : index + 1;
    ranked.push({ ...player, rank });
  });
  return ranked;
}
