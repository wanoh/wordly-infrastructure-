import { describe, expect, it } from 'vitest';
import { readCookie } from '../src/modules/realtime/socket-server.ts';

describe('readCookie (socket handshake)', () => {
  it('finds one cookie among several and decodes it like cookie-parser', () => {
    const header = 'wp_csrf=abc; wp_session=tok%2Ben; other=1';
    expect(readCookie(header, 'wp_session')).toBe('tok+en');
    expect(readCookie(header, 'wp_csrf')).toBe('abc');
    expect(readCookie('wp_session="quoted"', 'wp_session')).toBe('quoted');
  });

  it('returns undefined for missing, empty or malformed values', () => {
    expect(readCookie(undefined, 'wp_session')).toBeUndefined();
    expect(readCookie('wp_sessionx=1', 'wp_session')).toBeUndefined();
    expect(readCookie('wp_session=', 'wp_session')).toBeUndefined();
    expect(readCookie('wp_session=%E0%A4%A', 'wp_session')).toBeUndefined();
  });
});
