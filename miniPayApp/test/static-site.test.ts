import { describe, expect, it } from 'vitest';
import {
  cspPrecedesScripts,
  headersFile,
  initialScriptUrls,
  injectCspMeta,
  inlineScripts,
  matchRewrite,
  placeholderRewrites,
  redirectsFile,
} from '../scripts/lib/static-site';

const page = [
  '<!DOCTYPE html><html><head><meta charSet="utf-8"/>',
  '<link rel="preload" as="script" fetchPriority="low" href="/_next/static/chunks/low.js"/>',
  '<link rel="preload" href="/font.woff2" as="font"/>',
  '<link rel="modulepreload" href="/_next/static/chunks/mod.js"/>',
  '<script src="/_next/static/chunks/a.js" async=""></script>',
  '<script src="/_next/static/chunks/legacy.js" noModule=""></script>',
  '<script src="https://cdn.example.com/x.js"></script>',
  '</head><body><script>self.__next_f.push([0])</script>',
  '<script type="application/json">{"a":1}</script>',
  '<script type="module">import("/x")</script></body></html>',
].join('');

describe('inlineScripts', () => {
  it('returns executable inline scripts only', () => {
    expect(inlineScripts(page).map((s) => s.body)).toEqual([
      'self.__next_f.push([0])',
      'import("/x")',
    ]);
  });
});

describe('initialScriptUrls', () => {
  it('collects same-origin scripts and script preloads, skipping nomodule', () => {
    expect(initialScriptUrls(page).sort()).toEqual([
      '/_next/static/chunks/a.js',
      '/_next/static/chunks/low.js',
      '/_next/static/chunks/mod.js',
    ]);
  });
});

describe('injectCspMeta', () => {
  it('inserts the policy right after the charset, before any script', () => {
    const out = injectCspMeta(page, `script-src 'self' "x"`);
    expect(out).toContain(
      '<meta charSet="utf-8"/><meta http-equiv="Content-Security-Policy" content="script-src \'self\' &quot;x&quot;"/>',
    );
    expect(cspPrecedesScripts(out)).toBe(true);
    expect(cspPrecedesScripts(page)).toBe(false);
  });

  it('falls back to the start of <head>, and refuses a second policy or no head', () => {
    expect(injectCspMeta('<html><head><script></script></head></html>', 'a')).toBe(
      '<html><head><meta http-equiv="Content-Security-Policy" content="a"/><script></script></head></html>',
    );
    expect(() => injectCspMeta(injectCspMeta(page, 'a'), 'b')).toThrow(/already/);
    expect(() => injectCspMeta('<p>no head</p>', 'a')).toThrow(/no <head>/);
  });
});

describe('placeholder rewrites', () => {
  const rewrites = placeholderRewrites([
    'index.html',
    'r/_.html',
    'profile.html',
    'profile/_.html',
    'shop/_/x.html',
  ]);

  it('maps each prebuilt `_` page to a wildcard rewrite', () => {
    expect(rewrites).toEqual([
      { from: '/profile/*', to: '/profile/_' },
      { from: '/r/*', to: '/r/_' },
    ]);
    expect(redirectsFile(rewrites)).toBe('/profile/* /profile/_ 200\n/r/* /r/_ 200\n');
  });

  it('matches only paths below the prefix', () => {
    expect(matchRewrite('/r/ABC', rewrites)).toBe('/r/_');
    expect(matchRewrite('/profile/alice', rewrites)).toBe('/profile/_');
    expect(matchRewrite('/profile', rewrites)).toBeNull();
    expect(matchRewrite('/r/', rewrites)).toBeNull();
    expect(matchRewrite('/rooms', rewrites)).toBeNull();
  });
});

describe('headersFile', () => {
  it('writes the _headers format', () => {
    expect(headersFile([{ path: '/*', headers: { 'X-A': '1', 'X-B': '2' } }])).toBe(
      '/*\n  X-A: 1\n  X-B: 2\n',
    );
  });
});
