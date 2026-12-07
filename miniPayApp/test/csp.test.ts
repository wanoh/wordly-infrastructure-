import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hostHeaders, networkManifest, pagePolicy, scriptHash } from '../src/security/csp';

const directive = (policy: string, name: string) =>
  policy
    .split('; ')
    .find((d) => d.startsWith(`${name} `) || d === name)
    ?.split(' ')
    .slice(1);

describe('pagePolicy', () => {
  const policy = pagePolicy({ api: 'https://api.example.com' }, ['sha256-abc=', 'sha256-abc=']);

  it('allows inline scripts by hash only, never unsafe-inline or unsafe-eval', () => {
    expect(directive(policy, 'script-src')).toEqual(["'self'", "'sha256-abc='"]);
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).not.toContain('unsafe-eval');
  });

  it('limits connections to self and the configured origins', () => {
    expect(directive(policy, 'connect-src')).toEqual(["'self'", 'https://api.example.com']);
    const withSocket = pagePolicy(
      { api: 'https://api.example.com', socket: 'https://rt.example.com', rpc: ['https://rpc.x'] },
      [],
    );
    expect(directive(withSocket, 'connect-src')).toEqual([
      "'self'",
      'https://api.example.com',
      'https://rt.example.com',
      'wss://rt.example.com',
      'https://rpc.x',
    ]);
  });

  it('locks down everything else', () => {
    expect(directive(policy, 'default-src')).toEqual(["'self'"]);
    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    expect(directive(policy, 'base-uri')).toEqual(["'none'"]);
    expect(directive(policy, 'frame-src')).toEqual(["'none'"]);
    expect(directive(policy, 'upgrade-insecure-requests')).toEqual([]);
    // frame-ancestors is ignored in meta tags; it goes in the host header.
    expect(policy).not.toContain('frame-ancestors');
    expect(hostHeaders("'none'")['Content-Security-Policy']).toBe("frame-ancestors 'none'");
  });
});

describe('scriptHash', () => {
  it('matches the browser hash of the exact script body', async () => {
    const body = 'self.__next_f.push([1,"x"])';
    const expected = createHash('sha256').update(body).digest('base64');
    expect(await scriptHash(body)).toBe(`sha256-${expected}`);
  });
});

describe('networkManifest', () => {
  it('lists every origin the CSP allows, with a purpose', () => {
    const manifest = networkManifest({
      api: 'https://api.example.com',
      socket: 'https://api.example.com',
      rpc: ['https://forno.celo.org'],
    });
    expect(manifest.map((e) => e.origin)).toEqual([
      'self',
      'https://api.example.com',
      'https://forno.celo.org',
    ]);
    expect(manifest.every((e) => e.purpose.length > 0)).toBe(true);
  });
});
