import { describe, expect, it } from 'vitest';
import { missingConsents } from '../src/profile/consent';

const at = '2026-12-07T10:00:00.000Z';

describe('missingConsents', () => {
  it('needs both documents at first', () => {
    expect(
      missingConsents({ current: { terms: 't2', privacy: 'p1', analytics: 'a1' }, granted: [] }),
    ).toEqual(['terms', 'privacy']);
  });

  it('asks again only for a document whose version changed', () => {
    expect(
      missingConsents({
        current: { terms: 't2', privacy: 'p1', analytics: 'a1' },
        granted: [
          { kind: 'terms', version: 't1', grantedAt: at },
          { kind: 'privacy', version: 'p1', grantedAt: at },
          { kind: 'analytics', version: 'a1', grantedAt: at },
        ],
      }),
    ).toEqual(['terms']);
  });

  it('is satisfied by the current versions', () => {
    expect(
      missingConsents({
        current: { terms: 't2', privacy: 'p1', analytics: 'a1' },
        granted: [
          { kind: 'privacy', version: 'p1', grantedAt: at },
          { kind: 'terms', version: 't2', grantedAt: at },
        ],
      }),
    ).toEqual([]);
  });
});
