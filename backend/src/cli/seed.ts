import { parseArgs } from 'node:util';
import { seedAchievements } from '../db/seeds/achievements.ts';
import { seedCosmetics } from '../db/seeds/cosmetics.ts';
import { seedGames } from '../db/seeds/games.ts';
import { seedGemProducts } from '../db/seeds/gem-products.ts';
import { seedPlans } from '../db/seeds/plans.ts';
import { seedRewards } from '../db/seeds/rewards.ts';
import { cliDatabase, fail } from './common.ts';

/**
 * `seed:all` / `seed:plans` (CLAUDE.md commands): idempotent reference data needed in every
 * environment. Word lists and schedules are separate, deliberate steps.
 */
const SEEDS = ['games', 'plans', 'rewards', 'cosmetics', 'achievements', 'gem-products'] as const;
const { values } = parseArgs({ options: { only: { type: 'string' } } });
const only = values.only;
if (only !== undefined && !(SEEDS as readonly string[]).includes(only)) {
  fail(`Unknown seed "${only}" (available: ${SEEDS.join(', ')})`);
}
const { pool, db } = cliDatabase();
try {
  if (only === undefined || only === 'games') {
    process.stdout.write(`games: ${await seedGames(db)} upserted\n`);
  }
  if (only === undefined || only === 'plans') {
    const r = await seedPlans(db);
    process.stdout.write(`plans: ${r.plans} upserted, ${r.versionsCreated} new versions\n`);
  }
  if (only === undefined || only === 'rewards') {
    process.stdout.write(`rewards: ${await seedRewards(db)} new rules\n`);
  }
  if (only === undefined || only === 'cosmetics') {
    process.stdout.write(`cosmetics: ${await seedCosmetics(db)} new items\n`);
  }
  if (only === undefined || only === 'achievements') {
    process.stdout.write(`achievements: ${await seedAchievements(db)} new achievements\n`);
  }
  if (only === undefined || only === 'gem-products') {
    process.stdout.write(`gem products: ${await seedGemProducts(db)} new packs\n`);
  }
} finally {
  await pool.end();
}
