import { describe, expect, it } from 'vitest';
import { normalize } from '../src/index.js';

describe('normalize', () => {
  it.each([
    ['crane', 'CRANE'],
    ['CrAnE', 'CRANE'],
    ['  crane\n', 'CRANE'],
  ])('%j → %s', (input, expected) => {
    expect(normalize(input, { wordLength: 5 })).toEqual({ ok: true, word: expected });
  });

  it('applies NFC before validating (decomposed accents are still rejected as non A–Z)', () => {
    // "café" with combining acute: NFC folds it to é, which is outside A–Z.
    expect(normalize('cafés', { wordLength: 5 })).toEqual({
      ok: false,
      error: 'VALIDATION_FAILED',
    });
  });

  it.each(['cr4ne', 'cra ne', 'crané', 'straße', 'ﬁnal', 'ıvory', '🙂🙂🙂', ''])(
    'rejects non A–Z input %j',
    (input) => {
      expect(normalize(input, { wordLength: 5 })).toEqual({
        ok: false,
        error: 'VALIDATION_FAILED',
      });
    },
  );

  it.each(['cran', 'cranes'])('rejects wrong length %j', (input) => {
    expect(normalize(input, { wordLength: 5 })).toEqual({
      ok: false,
      error: 'INVALID_GUESS_LENGTH',
    });
  });

  it('accepts an explicit language', () => {
    expect(normalize('book', { wordLength: 4, language: 'en' })).toEqual({
      ok: true,
      word: 'BOOK',
    });
  });
});
