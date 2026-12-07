import { describe, expect, it } from 'vitest';
import {
  generateDeviceCredential,
  generatePublicHandle,
  hashDeviceCredential,
  isWellFormedDeviceCredential,
} from '../src/modules/identity/credentials.ts';
import { hashSessionToken } from '../src/modules/identity/session-tokens.ts';

describe('device credentials', () => {
  it('are 256-bit base64url, unique and well-formed', () => {
    const values = new Set(Array.from({ length: 500 }, generateDeviceCredential));
    expect(values.size).toBe(500);
    for (const v of values) {
      expect(Buffer.from(v, 'base64url')).toHaveLength(32);
      expect(isWellFormedDeviceCredential(v)).toBe(true);
    }
    expect(isWellFormedDeviceCredential('x')).toBe(false);
  });

  it('hash is peppered and domain-separated from session hashes', () => {
    const credential = generateDeviceCredential();
    const pepper = 'p'.repeat(32);
    const hash = hashDeviceCredential(pepper, credential);
    expect(hash).toHaveLength(32);
    expect(hash.equals(hashDeviceCredential(pepper, credential))).toBe(true);
    expect(hash.equals(hashDeviceCredential('q'.repeat(32), credential))).toBe(false);
    expect(hash.equals(hashSessionToken(pepper, credential))).toBe(false);
  });
});

describe('public handles', () => {
  it('are p + 10 chars from an unambiguous lowercase alphabet', () => {
    const handles = new Set(Array.from({ length: 2000 }, generatePublicHandle));
    expect(handles.size).toBe(2000);
    for (const h of handles) expect(h).toMatch(/^p[0-9a-hjkmnp-tv-z]{10}$/);
  });
});
