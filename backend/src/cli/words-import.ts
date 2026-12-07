import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { importWordList, WordListImportError } from '../modules/games/word-list.service.ts';
import { WORDS_PUBLISHED_CHANNEL } from '../modules/games/word-sets.ts';
import { cliDatabase, fail, notifyWordsPublished } from './common.ts';

const USAGE = `Usage: pnpm --filter backend words:import --file <path> --kind answer|allowed
  --version <id> --license <SPDX or text> --source <url or description>
  [--language en] [--length 5] [--sha256 <hex of raw file>] [--publish]`;

const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    kind: { type: 'string' },
    version: { type: 'string' },
    license: { type: 'string' },
    source: { type: 'string' },
    language: { type: 'string', default: 'en' },
    length: { type: 'string', default: '5' },
    sha256: { type: 'string' },
    publish: { type: 'boolean', default: false },
  },
});

const { file, kind, version, license, source } = values;
if (!file || !version || !license || !source || (kind !== 'answer' && kind !== 'allowed')) {
  fail(USAGE);
}
if (values.language !== 'en') fail('Only English (en) has a defined alphabet in the MVP');

const { pool, db } = cliDatabase();
try {
  const result = await importWordList(db, {
    content: await readFile(file, 'utf8'),
    language: 'en',
    kind,
    wordLength: Number(values.length),
    version,
    license,
    source,
    ...(values.sha256 !== undefined && { expectedSha256: values.sha256 }),
    publish: values.publish,
  });
  // Counts and checksums only: never echo the words themselves.
  process.stdout.write(
    `${result.status}: ${kind} list ${version} (${result.wordCount} words, sha256 ${result.checksum})${result.published ? ', published' : ', not published'}\n`,
  );
  if (result.published && (await notifyWordsPublished(WORDS_PUBLISHED_CHANNEL))) {
    process.stdout.write('notified API nodes to reload word sets\n');
  }
} catch (err) {
  if (err instanceof WordListImportError) {
    const lines = err.problems.slice(0, 20).map((p) => `  line ${p.line}: ${p.reason}`);
    fail([err.message, ...lines].join('\n'));
  }
  throw err;
} finally {
  await pool.end();
}
