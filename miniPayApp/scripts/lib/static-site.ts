/**
 * Pure helpers for the static export output (`out/`). Shared by postbuild, the bundle gate
 * and the preview server so all three agree on what the host does.
 */

export interface InlineScript {
  attributes: string;
  body: string;
}

const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script>/giu;
const NON_JS_TYPE = /\btype\s*=\s*["']?(?!(?:text|application)\/javascript|module)[^"'\s>]+/iu;

/** Inline (no `src`) executable scripts, in document order. JSON data blocks are skipped. */
export function inlineScripts(html: string): InlineScript[] {
  const found: InlineScript[] = [];
  for (const match of html.matchAll(SCRIPT_TAG)) {
    const attributes = match[1] ?? '';
    const body = match[2] ?? '';
    if (/\bsrc\s*=/iu.test(attributes) || NON_JS_TYPE.test(attributes)) continue;
    found.push({ attributes, body });
  }
  return found;
}

/**
 * Same-origin script URLs a page loads up front: `<script src>` and script preloads.
 * `nomodule` scripts (legacy polyfills) are skipped: module-capable browsers, including
 * the Android/iOS WebViews MiniPay runs in, never download them.
 */
export function initialScriptUrls(html: string): string[] {
  const urls = new Set<string>();
  for (const m of html.matchAll(/<script\b([^>]*)>/giu)) {
    const attrs = m[1] ?? '';
    if (/\bnomodule\b/iu.test(attrs)) continue;
    const src = /\bsrc="([^"]+)"/iu.exec(attrs)?.[1];
    if (src) urls.add(src);
  }
  for (const m of html.matchAll(/<link\b[^>]*>/giu)) {
    const tag = m[0];
    if (!/\brel="(?:preload|modulepreload)"/iu.test(tag)) continue;
    if (/\brel="preload"/iu.test(tag) && !/\bas="script"/iu.test(tag)) continue;
    const href = /\bhref="([^"]+)"/iu.exec(tag)?.[1];
    if (href) urls.add(href);
  }
  return [...urls].filter((u) => u.startsWith('/'));
}

/**
 * Puts the CSP meta tag first in `<head>` (after the charset declaration), before any
 * script it governs. Refuses pages that already carry one or have no head.
 */
export function injectCspMeta(html: string, policy: string): string {
  if (/http-equiv="Content-Security-Policy"/iu.test(html)) {
    throw new Error('page already has a CSP meta tag');
  }
  const tag = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/gu, '&quot;')}"/>`;
  const charset = /<meta charSet="utf-8"\/>/iu.exec(html);
  if (charset) {
    const end = charset.index + charset[0].length;
    return html.slice(0, end) + tag + html.slice(end);
  }
  const head = /<head[^>]*>/iu.exec(html);
  if (!head) throw new Error('page has no <head>');
  const end = head.index + head[0].length;
  return html.slice(0, end) + tag + html.slice(end);
}

export interface Rewrite {
  from: string;
  to: string;
}

/**
 * Host rewrites for dynamic routes prebuilt once as `_` (see src/lib/path-segment.ts):
 * `r/_.html` → `/r/*` serves `/r/_`. Paths are relative to `out/`, with `/` separators.
 */
export function placeholderRewrites(htmlFiles: readonly string[]): Rewrite[] {
  return htmlFiles
    .filter((f) => f.endsWith('/_.html'))
    .map((f) => {
      const dir = f.slice(0, -'/_.html'.length);
      return { from: `/${dir}/*`, to: `/${dir}/_` };
    })
    .sort((a, b) => a.from.localeCompare(b.from));
}

/** `_redirects` (Cloudflare Pages / Netlify syntax): status 200 = rewrite, URL unchanged. */
export function redirectsFile(rewrites: readonly Rewrite[]): string {
  return rewrites.map((r) => `${r.from} ${r.to} 200`).join('\n') + '\n';
}

export interface HeaderRule {
  path: string;
  headers: Record<string, string>;
}

/** `_headers` (Cloudflare Pages / Netlify syntax). */
export function headersFile(rules: readonly HeaderRule[]): string {
  return rules
    .map(
      (r) =>
        `${r.path}\n` +
        Object.entries(r.headers)
          .map(([k, v]) => `  ${k}: ${v}`)
          .join('\n'),
    )
    .join('\n')
    .concat('\n');
}

/** Rewrite target for a request path, if any (`*` matches one or more trailing segments). */
export function matchRewrite(pathname: string, rewrites: readonly Rewrite[]): string | null {
  for (const r of rewrites) {
    const prefix = r.from.slice(0, -1); // drop '*'
    if (pathname.startsWith(prefix) && pathname.length > prefix.length) return r.to;
  }
  return null;
}

/** True when the page carries a CSP meta tag placed before its first `<script>`. */
export function cspPrecedesScripts(html: string): boolean {
  const csp = html.search(/<meta http-equiv="Content-Security-Policy"/iu);
  const script = html.search(/<script\b/iu);
  return csp !== -1 && (script === -1 || csp < script);
}
