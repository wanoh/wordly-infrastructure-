import { games } from '../schema/index.ts';
import type { Database } from '../../infra/db.ts';

/** Catalogue seed (General PRD §7: Classic-5 daily, practice, H2H). Idempotent upsert. */
export const GAME_SEEDS: (typeof games.$inferInsert)[] = [
  {
    id: 'classic5',
    name: 'Classic',
    wordLength: 5,
    maxAttempts: 6,
    modes: ['daily', 'practice', 'match'],
    minTier: 'explorer',
    config: { languages: ['en'] },
    active: true,
  },
];

export async function seedGames(db: Database): Promise<number> {
  for (const game of GAME_SEEDS) {
    await db
      .insert(games)
      .values(game)
      .onConflictDoUpdate({
        target: games.id,
        set: {
          name: game.name,
          wordLength: game.wordLength,
          maxAttempts: game.maxAttempts,
          modes: game.modes,
          minTier: game.minTier,
          config: game.config,
          active: game.active,
        },
      });
  }
  return GAME_SEEDS.length;
}
