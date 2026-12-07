import type { GameSummary, TodayChallengeResponse } from '@wordplay/schemas';
import { PlanId } from '@wordplay/schemas';
import { and, asc, eq } from 'drizzle-orm';
import { dailyChallenges, games } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database } from '../../infra/db.ts';
import { nextResetAt, puzzleDateFor } from './daily-time.ts';

/**
 * Whether a player already has a daily session for a challenge. Game sessions arrive in
 * M2-5; until then nobody has played.
 */
export type DailyPlayedLookup = (playerId: string, challengeId: string) => Promise<boolean>;
export const nobodyHasPlayed: DailyPlayedLookup = () => Promise.resolve(false);

export interface GamesServiceOptions {
  db: Database;
  dailyTimeZone: string;
  playedLookup?: DailyPlayedLookup;
  now?: () => Date;
}

/** Catalogue and daily challenge read paths (Backend PRD §5.3). Never selects answers. */
export class GamesService {
  readonly #db: Database;
  readonly #tz: string;
  readonly #played: DailyPlayedLookup;
  readonly #now: () => Date;

  constructor(options: GamesServiceOptions) {
    this.#db = options.db;
    this.#tz = options.dailyTimeZone;
    this.#played = options.playedLookup ?? nobodyHasPlayed;
    this.#now = options.now ?? (() => new Date());
  }

  async catalogue(): Promise<GameSummary[]> {
    const rows = await this.#db
      .select()
      .from(games)
      .where(eq(games.active, true))
      .orderBy(asc(games.id));
    return rows.map((g) => ({
      id: g.id,
      name: g.name,
      wordLength: g.wordLength,
      maxAttempts: g.maxAttempts,
      modes: g.modes as GameSummary['modes'],
      minTier: PlanId.parse(g.minTier),
      languages: g.config.languages,
    }));
  }

  async today(input: {
    gameId: string;
    language?: string | undefined;
    playerId?: string | undefined;
  }): Promise<TodayChallengeResponse> {
    const [game] = await this.#db
      .select()
      .from(games)
      .where(and(eq(games.id, input.gameId), eq(games.active, true)))
      .limit(1);
    if (!game?.modes.includes('daily')) {
      throw new AppError('NOT_FOUND', 'Unknown game');
    }
    const language = input.language ?? game.config.languages[0];
    if (language === undefined || !game.config.languages.includes(language)) {
      throw new AppError('NOT_FOUND', 'Game not offered in that language');
    }
    const now = this.#now();
    const puzzleDate = puzzleDateFor(now, this.#tz);
    const [challenge] = await this.#db
      .select({ id: dailyChallenges.id })
      .from(dailyChallenges)
      .where(
        and(
          eq(dailyChallenges.gameId, game.id),
          eq(dailyChallenges.language, language),
          eq(dailyChallenges.puzzleDate, puzzleDate),
        ),
      )
      .limit(1);
    if (challenge === undefined) {
      // Ops failure: the schedule must run ≥ 60 days ahead (General PRD §7.2).
      throw new AppError('MAINTENANCE', "Today's puzzle is not available yet");
    }
    return {
      challengeId: challenge.id,
      puzzleDate,
      wordLength: game.wordLength,
      maxAttempts: game.maxAttempts,
      nextResetAt: nextResetAt(now, this.#tz).toISOString(),
      played:
        input.playerId === undefined ? false : await this.#played(input.playerId, challenge.id),
    };
  }
}
