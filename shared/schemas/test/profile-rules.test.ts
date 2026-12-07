import { describe, expect, it } from 'vitest';
import {
  NICKNAME_MAX,
  NICKNAME_MIN,
  ProfileOptions,
  nicknameFormatIssue,
  normalizeNickname,
} from '../src/index.js';

describe('nickname format (shared by forms and the server)', () => {
  it('normalizes like the server', () => {
    expect(normalizeNickname('  Ｐａｕｌ   the  1st ')).toBe('Paul the 1st');
  });

  it.each([
    ['', 'too_short'],
    ['   ', 'too_short'],
    ['ab', 'too_short'],
    ['a'.repeat(NICKNAME_MIN), null],
    ['a'.repeat(NICKNAME_MAX), null],
    ['a'.repeat(NICKNAME_MAX + 1), 'too_long'],
    ['ab!', 'invalid_characters'],
    ['___', 'invalid_characters'],
    ['._', 'too_short'],
    ['zoé_42', null],
    ['Wanjiru K.', null],
    ['山田太郎', null],
  ] as const)('%j → %s', (input, expected) => {
    expect(nicknameFormatIssue(input)).toBe(expected);
  });

  it('composes combining accents (NFKC) before checking', () => {
    expect(nicknameFormatIssue('e\u0301mile')).toBeNull();
  });

  it('counts code points, not UTF-16 units', () => {
    expect(nicknameFormatIssue('𝒜'.repeat(NICKNAME_MAX))).not.toBe('too_long');
  });
});

describe('ProfileOptions', () => {
  it('requires at least one language', () => {
    expect(ProfileOptions.safeParse({ languages: [] }).success).toBe(false);
    expect(ProfileOptions.parse({ languages: ['en', 'sw'] }).languages).toEqual(['en', 'sw']);
  });
});
