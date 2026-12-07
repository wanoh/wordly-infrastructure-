/**
 * CI gate on the built export (run after `pnpm build`):
 *  - landing initial JS within budget, no wallet code, no source maps (MINI-002, PRD §9);
 *  - every page has its CSP meta tag ahead of any script (MiniPay PRD §11).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analyse, kb, LANDING_JS_BUDGET_BYTES, violations, type BundleFile } from './lib/bundle.ts';
import { listFiles } from './lib/files.ts';
import { cspPrecedesScripts, initialScriptUrls, inlineScripts } from './lib/static-site.ts';

const OUT = join(import.meta.dirname, '..', 'out');
const html = await readFile(join(OUT, 'index.html'), 'utf8');

const files: BundleFile[] = [];
for (const url of initialScriptUrls(html)) {
  files.push({ name: url, content: await readFile(join(OUT, url.split('?')[0] ?? url), 'utf8') });
}
// Next writes the page's RSC payload as inline scripts; it is parsed and run too.
files.push({
  name: '(inline scripts)',
  content: inlineScripts(html)
    .map((s) => s.body)
    .join('\n'),
});

const report = analyse(files);
for (const f of [...report.files].sort((a, b) => b.gzipBytes - a.gzipBytes)) {
  console.log(`${kb(f.gzipBytes).padStart(9)}  ${f.name}`);
}
console.log(
  `landing initial JS: ${kb(report.totalGzipBytes)} gzipped (budget ${kb(LANDING_JS_BUDGET_BYTES)})`,
);
const problems = violations(report);
for (const page of (await listFiles(OUT)).filter((f) => f.endsWith('.html'))) {
  if (!cspPrecedesScripts(await readFile(join(OUT, page), 'utf8'))) {
    problems.push(`${page} has no CSP meta tag ahead of its scripts (MiniPay PRD §11)`);
  }
}
if (problems.length > 0) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log('✓ landing bundle gate passed');
