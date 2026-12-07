import { parseArgs } from 'node:util';
import { seedGames } from '../db/seeds/games.ts';
import { cliDatabase, fail } from './common.ts';

/**
 * `seed:all` (CLAUDE.md commands): idempotent reference data needed in every environment.
 * Plans join in M2-6. Word lists and schedules are separate, deliberate steps.
 */
const { values } = parseArgs({ options: { only: { type: 'string' } } });
const { pool, db } = cliDatabase();
try {
  if (values.only === undefined || values.only === 'games') {
    process.stdout.write(`games: ${await seedGames(db)} upserted\n`);
  } else {
    fail(`Unknown seed "${values.only}" (available: games)`);
  }
} finally {
  await pool.end();
}
