import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { seedGames } from '../db/seeds/games.ts';
import { puzzleDateFor } from '../modules/games/daily-time.ts';
import { generateSchedule } from '../modules/games/schedule.service.ts';
import { importWordList } from '../modules/games/word-list.service.ts';
import { WORDS_PUBLISHED_CHANNEL } from '../modules/games/word-sets.ts';
import { cliDatabase, fail, notifyWordsPublished } from './common.ts';

/**
 * Local/staging convenience: games + the self-authored DEV SAMPLE word lists + 90 days of
 * schedule. Refuses production: real lists need a recorded licence (D-08).
 */
if (process.env['DEPLOY_ENV'] === 'production') fail('seed:dev must never run in production');

const DEV_VERSION = 'dev-sample-1';
const LICENSE = 'Self-authored development sample (not for production)';
const dir = fileURLToPath(new URL('../../seed-data/dev/', import.meta.url));

const { pool, db } = cliDatabase();
try {
  await seedGames(db);
  for (const kind of ['answer', 'allowed'] as const) {
    const file = `${dir}en-5-${kind === 'answer' ? 'answers' : 'allowed'}.txt`;
    const result = await importWordList(db, {
      content: await readFile(file, 'utf8'),
      language: 'en',
      kind,
      wordLength: 5,
      version: DEV_VERSION,
      license: LICENSE,
      source: 'backend/seed-data/dev',
      publish: true,
    });
    process.stdout.write(`${kind}: ${result.status} (${result.wordCount} words)\n`);
  }
  const from = puzzleDateFor(new Date(), process.env['DAILY_TZ'] ?? 'UTC');
  const schedule = await generateSchedule(db, {
    gameId: 'classic5',
    language: 'en',
    from,
    days: 90,
  });
  process.stdout.write(`schedule from ${from}: ${schedule.created} created\n`);
  await notifyWordsPublished(WORDS_PUBLISHED_CHANNEL);
} finally {
  await pool.end();
}
