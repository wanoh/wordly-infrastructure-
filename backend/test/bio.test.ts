import { describe, expect, it } from 'vitest';
import { checkBio } from '../src/modules/profiles/bio.ts';

const reason = (input: string) => {
  const r = checkBio(input);
  return r.ok ? 'ok' : r.reason;
};

describe('checkBio', () => {
  it('accepts ordinary text in any language, emoji included', () => {
    for (const bio of [
      'Word nerd from Nairobi. 5 letters at a time 🧠',
      'J’adore les mots croisés !',
      'Napenda michezo ya maneno',
      'Gosto de palavras. Nível: 3/5',
      'Born in 1994, playing since day 1',
      'e.g. I like puzzles, i.e. lots',
      'Score 4.5 out of 5',
    ]) {
      expect(reason(bio), bio).toBe('ok');
    }
  });

  it('strips control and bidi characters, normalizes, trims; empty → null', () => {
    const r = checkBio('  Hi\u0000 there\u202E\u2066 \u200B ');
    expect(r).toEqual({ ok: true, bio: 'Hi there' });
    expect(checkBio('   ')).toEqual({ ok: true, bio: null });
    expect(checkBio('line one\r\nline two')).toEqual({ ok: true, bio: 'line one\nline two' });
    expect(checkBio('a\n\n\n\nb')).toEqual({ ok: true, bio: 'a\n\nb' });
  });

  it('counts code points: 160 max', () => {
    expect(reason('a'.repeat(160))).toBe('ok');
    expect(reason('😀'.repeat(160))).toBe('ok');
    expect(reason('a'.repeat(161))).toBe('too_long');
  });

  it('rejects URLs, including bare domains and obfuscation', () => {
    for (const bad of [
      'visit https://scam.example',
      'http://x.co',
      'www.example.org',
      'find me at scam.com',
      'telegram t.me/somebody',
      'bit.ly/abc',
      'wa.me/254700000000',
      'scam dot com',
      'SCAM.COM',
      'mysite.io/path',
      'example[.]com',
    ]) {
      expect(reason(bad), bad).toBe('contains_url');
    }
  });

  it('rejects email addresses', () => {
    for (const bad of ['me@example.com', 'mail me: a.b+c@d.co.ke', 'name at gmail dot com']) {
      expect(reason(bad), bad).toMatch(/^contains_(email|url)$/);
    }
  });

  it('rejects phone numbers in common formats', () => {
    for (const bad of [
      '+254 700 000 000',
      '0700000000',
      '(020) 123-4567',
      '+33 6 12 34 56 78',
      'call 0 7 0 0 1 2 3 4 5 6',
      'whatsapp: 0700-000-000',
    ]) {
      expect(reason(bad), bad).toBe('contains_phone');
    }
  });
});
