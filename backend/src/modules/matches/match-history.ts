import type { MatchHistoryItem, MatchHistoryResponse } from '@wordplay/schemas';
import { and, desc, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { matchPlayers, matches, players } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database } from '../../infra/db.ts';
import type { Entitlements } from '../subscriptions/entitlements.service.ts';

const ENDED = ['completed', 'aborted'] as const;
const DAY_MS = 86_400_000;

export interface MatchHistoryOptions {
  db: Database;
  entitlements: Pick<Entitlements, 'feature'>;
  now?: () => Date;
}

interface Cursor {
  endedAt: Date;
  id: string;
}

/** Opaque page cursor: base64url of `<endedAt ms>.<match id>`. */
export function encodeCursor(c: Cursor): string {
  return Buffer.from(`${String(c.endedAt.getTime())}.${c.id}`).toString('base64url');
}

export function decodeCursor(raw: string): Cursor {
  const [ms, id, extra] = Buffer.from(raw, 'base64url').toString('utf8').split('.');
  const time = Number(ms);
  if (
    extra !== undefined ||
    id === undefined ||
    !/^[0-9a-f-]{36}$/u.test(id) ||
    !Number.isSafeInteger(time)
  ) {
    throw new AppError('VALIDATION_FAILED', 'Invalid cursor');
  }
  return { endedAt: new Date(time), id };
}

/**
 * `GET /v1/matches/history` (Backend PRD §5.3): the caller's ended matches within the
 * plan's `history.days`, newest first (ended at, then id), keyset-paged. No answers.
 */
export class MatchHistoryService {
  readonly #o: MatchHistoryOptions;

  constructor(options: MatchHistoryOptions) {
    this.#o = options;
  }

  async history(
    playerId: string,
    input: { cursor?: string | undefined; limit: number },
  ): Promise<MatchHistoryResponse> {
    const windowDays = await this.#o.entitlements.feature(playerId, 'history.days');
    const now = (this.#o.now ?? (() => new Date()))();
    const since = new Date(now.getTime() - windowDays * DAY_MS);
    const after = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    const db = this.#o.db;

    const rows = await db
      .select({
        id: matches.id,
        roomId: matches.roomId,
        gameId: matches.gameId,
        status: matches.status,
        endedAt: matches.endedAt,
        config: matches.config,
        rank: matchPlayers.rank,
        myStatus: matchPlayers.status,
        attemptsUsed: matchPlayers.attemptsUsed,
      })
      .from(matchPlayers)
      .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
      .where(
        and(
          eq(matchPlayers.playerId, playerId),
          inArray(matches.status, [...ENDED]),
          gte(matches.endedAt, since),
          after === undefined
            ? undefined
            : or(
                lt(matches.endedAt, after.endedAt),
                and(eq(matches.endedAt, after.endedAt), lt(matches.id, after.id)),
              ),
        ),
      )
      .orderBy(desc(matches.endedAt), desc(matches.id))
      .limit(input.limit + 1);

    const page = rows.slice(0, input.limit);
    const ids = page.map((r) => r.id);
    const others =
      ids.length === 0
        ? []
        : await db
            .select({ matchId: matchPlayers.matchId, handle: players.publicHandle })
            .from(matchPlayers)
            .innerJoin(players, eq(players.id, matchPlayers.playerId))
            .where(and(inArray(matchPlayers.matchId, ids), ne(matchPlayers.playerId, playerId)))
            .orderBy(sql`${players.publicHandle}`);

    const items: MatchHistoryItem[] = page.map((r) => {
      if (r.endedAt === null) throw new Error('ended match without ended_at');
      return {
        id: r.id,
        roomId: r.roomId,
        gameId: r.gameId,
        status: r.status as MatchHistoryItem['status'],
        endedAt: r.endedAt.toISOString(),
        rank: r.status === 'completed' ? r.rank : null,
        myStatus: r.myStatus,
        attemptsUsed: r.attemptsUsed,
        maxAttempts: r.config.maxAttempts,
        opponents: others.filter((o) => o.matchId === r.id).map((o) => o.handle),
      };
    });
    const last = page.at(-1);
    return {
      matches: items,
      nextCursor:
        rows.length > input.limit && last?.endedAt
          ? encodeCursor({ endedAt: last.endedAt, id: last.id })
          : null,
      windowDays,
    };
  }
}
