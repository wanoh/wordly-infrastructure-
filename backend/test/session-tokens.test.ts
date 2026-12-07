import { describe, expect, it } from 'vitest';
import {
  csrfTokenFor,
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
  safeEqual,
} from '../src/modules/identity/session-tokens.ts';

const SECRET = 'x'.repeat(32);

describe('session tokens', () => {
  it('are 256-bit base64url strings and unique', () => {
    const tokens = new Set(Array.from({ length: 1000 }, generateSessionToken));
    expect(tokens.size).toBe(1000);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
      expect(isWellFormedSessionToken(token)).toBe(true);
    }
  });

  it('rejects malformed tokens before any lookup', () => {
    for (const bad of [
      '',
      'short',
      'a'.repeat(42),
      'a'.repeat(44),
      `${'a'.repeat(42)}=`,
      `${'a'.repeat(42)}+`,
    ]) {
      expect(isWellFormedSessionToken(bad), bad).toBe(false);
    }
  });

  it('hash is keyed by SESSION_SECRET, deterministic and never the token itself', () => {
    const token = generateSessionToken();
    const hash = hashSessionToken(SECRET, token);
    expect(hash).toHaveLength(32);
    expect(hash.equals(hashSessionToken(SECRET, token))).toBe(true);
    expect(hash.equals(hashSessionToken('y'.repeat(32), token))).toBe(false);
    expect(hash.equals(Buffer.from(token, 'base64url'))).toBe(false);
  });

  it('CSRF token is bound to the session id and differs from the session hash domain', () => {
    const a = csrfTokenFor(SECRET, '0190a3f4-0000-7000-8000-000000000001');
    const b = csrfTokenFor(SECRET, '0190a3f4-0000-7000-8000-000000000002');
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(a).toBe(csrfTokenFor(SECRET, '0190a3f4-0000-7000-8000-000000000001'));
    expect(csrfTokenFor('y'.repeat(32), '0190a3f4-0000-7000-8000-000000000001')).not.toBe(a);
  });

  it('safeEqual compares strings of any length without throwing', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
  });
});
