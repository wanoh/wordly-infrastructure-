import { parseArgs } from 'node:util';
import { addDays, isIsoDate, puzzleDateFor } from '../modules/games/daily-time.ts';
import { generateSchedule } from '../modules/games/schedule.service.ts';
import { cliDatabase, fail } from './common.ts';

const USAGE = `Usage: pnpm --filter backend schedule:generate --game classic5
  [--language en] [--from YYYY-MM-DD (default: today in DAILY_TZ)] [--days 90]`;

const { values } = parseArgs({
  options: {
    game: { type: 'string' },
    language: { type: 'string', default: 'en' },
    from: { type: 'string' },
    days: { type: 'string', default: '90' },
  },
});
if (!values.game) fail(USAGE);
const from = values.from ?? puzzleDateFor(new Date(), process.env['DAILY_TZ'] ?? 'UTC');
if (!isIsoDate(from)) fail(`--from must be a valid YYYY-MM-DD date\n${USAGE}`);

const { pool, db } = cliDatabase();
try {
  const result = await generateSchedule(db, {
    gameId: values.game,
    language: values.language,
    from,
    days: Number(values.days),
  });
  // Never print scheduled words (LOOPHOLES L5): counts only.
  process.stdout.write(
    `${values.game}/${values.language} ${from}..${addDays(from, Number(values.days) - 1)}: ${result.created} created, ${result.alreadyScheduled} already scheduled\n`,
  );
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
} finally {
  await pool.end();
}
