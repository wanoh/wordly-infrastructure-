import { describe, expect, it } from 'vitest';
import { checkNickname, nicknameSkeleton } from '../src/modules/profiles/nickname.ts';

const ok = (input: string) => {
  const result = checkNickname(input);
  if (!result.ok) throw new Error(`${input} rejected: ${result.reason}`);
  return result;
};
const reason = (input: string) => {
  const result = checkNickname(input);
  return result.ok ? 'ok' : result.reason;
};

describe('checkNickname: accepted', () => {
  it.each([
    'Amani',
    'wordsmith_42',
    'Jean-Luc',
    'mr. fox',
    'Zoë',
    'Ngozi',
    'Ирина', // Cyrillic only
    'Γιώργος', // Greek only
    '山田太郎', // Han
    'やまだ', // Hiragana
    'ヤマダ太郎', // Katakana + Han (Japanese)
    'محمد', // Arabic
    'abc', // minimum length
    'a'.repeat(20), // maximum length
  ])('%s', (input) => {
    expect(ok(input).nickname).toBe(input.normalize('NFKC'));
  });

  it('NFKC-normalizes, trims and collapses inner spaces', () => {
    expect(ok('  Ｆｕｌｌ　Width  ').nickname).toBe('Full Width');
    expect(ok('Zoë').nickname).toBe('Zoë'); // combining diaeresis composes
    expect(ok('a  b   c').nickname).toBe('a b c');
  });

  it('keeps names that merely contain a short brand term', () => {
    for (const name of [
      'Marcelo',
      'badminton',
      'Celoteam',
      'operation',
      'Nazir',
      'Spice Girl',
      'Team Rocket',
      'modest',
    ]) {
      expect(reason(name), name).toBe('ok');
    }
  });
});

describe('checkNickname: rejected', () => {
  it('length after normalization (code points, not UTF-16 units)', () => {
    expect(reason('ab')).toBe('too_short');
    expect(reason('')).toBe('too_short');
    expect(reason('   ')).toBe('too_short');
    expect(reason('   ab   ')).toBe('too_short');
    expect(reason('a'.repeat(21))).toBe('too_long');
    expect(reason('山'.repeat(20))).toBe('ok');
    expect(reason('山'.repeat(21))).toBe('too_long');
  });

  it('characters outside letters, digits, space, _ . -', () => {
    for (const bad of [
      'emoji😀x',
      'a@b.c',
      'tab\there',
      'new\nline',
      'semi;colon',
      'quote"x',
      'slash/x',
    ]) {
      expect(reason(bad), JSON.stringify(bad)).toBe('invalid_characters');
    }
  });

  it('invisible and bidi control characters', () => {
    for (const bad of [
      'zero\u200Bwidth',
      'joi\u200Dner',
      'rtl\u202Eoverride',
      'bom\uFEFFx',
      'soft\u00ADhyphen',
    ]) {
      expect(reason(bad), JSON.stringify(bad)).toBe('invalid_characters');
    }
  });

  it('combining marks that do not compose under NFKC', () => {
    expect(reason('zalgo̶̶̶')).toBe('invalid_characters');
  });

  it('only punctuation or digits is not a name', () => {
    expect(reason('...')).toBe('invalid_characters');
    expect(reason('12345')).toBe('ok'); // digits are allowed by the PRD charset
    expect(reason('_-_')).toBe('invalid_characters');
  });

  it('mixed scripts (homoglyph spoofing)', () => {
    expect(reason('pаypal')).toBe('mixed_scripts'); // Cyrillic а
    expect(reason('Γeorge')).toBe('mixed_scripts'); // Greek Γ
    expect(reason('abc٣')).toBe('mixed_scripts'); // Arabic-Indic digit
  });

  it('brand and staff terms, including look-alikes and separators', () => {
    for (const bad of [
      'MiniPay',
      'mini_pay',
      'M1n1Pay',
      'MINIPAY Help',
      'Wordplay Support',
      'support',
      'SUPP0RT',
      'the.official',
      '0fficial',
      'Admin',
      'admin123',
      'Admin_team',
      'CeloTeam',
      'celo',
      'Celo Dev',
      'Opera',
      'opera-help',
      'Ministry of MiniPay',
      'мinipay'.normalize('NFKC'),
    ]) {
      expect(reason(bad), bad).toMatch(/^(blocked|mixed_scripts)$/);
    }
  });
});

describe('nicknameSkeleton (uniqueness key)', () => {
  it('folds case, look-alikes and separators so impersonation collides', () => {
    const base = nicknameSkeleton('Paul');
    for (const lookalike of ['paul', 'PAUL', 'Pau1', 'P.a.u.l', 'p_a-u l']) {
      expect(nicknameSkeleton(lookalike), lookalike).toBe(base);
    }
    expect(nicknameSkeleton('Paula')).not.toBe(base);
  });

  it('maps Cyrillic/Greek homoglyphs to Latin within single-script names', () => {
    expect(nicknameSkeleton('Сосо')).toBe(nicknameSkeleton('coco')); // all-Cyrillic look-alike
    expect(nicknameSkeleton('ΑΒΕ')).toBe(nicknameSkeleton('abe'));
  });

  it('treats sharp s and dotless i as their Latin folds', () => {
    expect(nicknameSkeleton('Straße')).toBe(nicknameSkeleton('strasse'));
    expect(nicknameSkeleton('ıvan')).toBe(nicknameSkeleton('ivan'));
  });
});
