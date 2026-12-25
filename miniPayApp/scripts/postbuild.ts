/**
 * Runs after `next build` (static export) and finishes `out/` for a static host:
 *  1. a per-page CSP meta tag allowing that page's inline scripts by hash only;
 *  2. `_headers` (security headers, frame-ancestors, immutable caching for hashed assets);
 *  3. `_redirects` rewriting dynamic routes to their prebuilt `_` page;
 *  4. `network-manifest.json`, the origin list the CSP is built from (MiniPay PRD §1.14).
 * Also fails on any source map in the output.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parsePublicEnv } from '../src/config/public-env.ts';
import { hostHeaders, networkManifest, pagePolicy, scriptHash } from '../src/security/csp.ts';
import { listFiles } from './lib/files.ts';
import {
  headersFile,
  injectCspMeta,
  inlineScripts,
  placeholderRewrites,
  redirectsFile,
} from './lib/static-site.ts';

const OUT = join(import.meta.dirname, '..', 'out');

const env = parsePublicEnv(process.env);
const frameAncestors = process.env['MINIPAY_FRAME_ANCESTORS'] ?? "'none'";
if (
  !/^(?:'none'|'self'|(?:'self' )?(?:https:\/\/[a-z0-9.-]+(?::\d+)? ?)+)$/u.test(frameAncestors)
) {
  throw new Error("MINIPAY_FRAME_ANCESTORS must be 'none', 'self' or https origins");
}
// Socket.IO runs on the API origin (`/socket.io/`): its ws(s): variant joins connect-src.
const origins = { api: env.NEXT_PUBLIC_API_ORIGIN, socket: env.NEXT_PUBLIC_API_ORIGIN };

const files = await listFiles(OUT);
const maps = files.filter((f) => f.endsWith('.map'));
if (maps.length > 0) throw new Error(`source maps in the export: ${maps.join(', ')}`);

const pages = files.filter((f) => f.endsWith('.html'));
let hashes = 0;
for (const page of pages) {
  const path = join(OUT, page);
  const html = await readFile(path, 'utf8');
  const inline = await Promise.all(inlineScripts(html).map((s) => scriptHash(s.body)));
  hashes += inline.length;
  await writeFile(path, injectCspMeta(html, pagePolicy(origins, inline)));
}

await writeFile(
  join(OUT, '_headers'),
  headersFile([
    { path: '/*', headers: hostHeaders(frameAncestors) },
    {
      path: '/_next/static/*',
      headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
    },
  ]),
);
await writeFile(join(OUT, '_redirects'), redirectsFile(placeholderRewrites(pages)));
await writeFile(
  join(OUT, 'network-manifest.json'),
  JSON.stringify({ origins: networkManifest(origins) }, null, 2) + '\n',
);

console.log(
  `postbuild: CSP added to ${pages.length} pages (${hashes} inline script hashes); ` +
    `_headers, _redirects, network-manifest.json written`,
);
