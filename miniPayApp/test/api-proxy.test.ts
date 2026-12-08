import { describe, expect, it } from 'vitest';
import { isApiPath, upstreamHeaders } from '../scripts/lib/api-proxy';

describe('isApiPath', () => {
  it('matches API and health paths only', () => {
    expect(isApiPath('/v1/auth/session')).toBe(true);
    expect(isApiPath('/health/live')).toBe(true);
    expect(isApiPath('/v1')).toBe(false);
    expect(isApiPath('/v10/x')).toBe(false);
    expect(isApiPath('/home')).toBe(false);
    expect(isApiPath('/legal/v1/')).toBe(false);
  });
});

describe('upstreamHeaders', () => {
  it('keeps cookies, Origin and CSRF; drops hop-by-hop and Host', () => {
    const h = upstreamHeaders(
      {
        host: 'qa.example.app',
        cookie: 'wp_session=a; wp_csrf=b',
        origin: 'https://qa.example.app',
        'x-csrf-token': 'b',
        connection: 'keep-alive',
        'transfer-encoding': 'chunked',
      },
      '127.0.0.1',
    );
    expect(h).toMatchObject({
      cookie: 'wp_session=a; wp_csrf=b',
      origin: 'https://qa.example.app',
      'x-csrf-token': 'b',
      'x-forwarded-host': 'qa.example.app',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '127.0.0.1',
    });
    expect(h).not.toHaveProperty('host');
    expect(h).not.toHaveProperty('connection');
    expect(h).not.toHaveProperty('transfer-encoding');
  });

  it("appends this hop to the tunnel's X-Forwarded-For", () => {
    expect(
      upstreamHeaders({ 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' }, '::1')[
        'x-forwarded-for'
      ],
    ).toBe('203.0.113.9, ::1');
  });
});
