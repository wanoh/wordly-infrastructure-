import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluate, fromFeedbackWire, isWin, toFeedbackWire } from '../src/index.js';

/**
 * Duplicate-letter table (General PRD §7.1). Expected values worked by hand with the
 * normative two-pass algorithm; wire format C=correct, P=present, A=absent.
 */
const TABLE: readonly (readonly [answer: string, guess: string, expected: string])[] = [
  ['ABBEY', 'BABES', 'PPCCA'],
  ['ABBEY', 'KEBAB', 'APCPP'],
  ['ABBEY', 'BABBY', 'PPCAC'],
  ['ABBEY', 'ABBEY', 'CCCCC'],
  ['CRANE', 'CRANE', 'CCCCC'],
  ['CRANE', 'NACRE', 'PPPPC'],
  ['CRANE', 'ZZZZZ', 'AAAAA'],
  ['SPEED', 'ERASE', 'PAAPP'],
  ['SPEED', 'EERIE', 'PPAAA'],
  ['SPEED', 'ABIDE', 'AAAPP'],
  ['SPEED', 'STEAL', 'CACAA'],
  ['SPEED', 'CREPE', 'AACPP'],
  ['SPEED', 'SPEED', 'CCCCC'],
  ['LLAMA', 'ALLEY', 'PCPAA'],
  ['LLAMA', 'LEVEL', 'CAAAP'],
  ['LLAMA', 'LOLLY', 'CAPAA'],
  ['ROBOT', 'FLOOR', 'AAPCP'],
  ['ROBOT', 'OOOOO', 'ACACA'],
  ['EERIE', 'SPEED', 'AAPPA'],
  ['EERIE', 'THREE', 'AACPC'],
  ['GEESE', 'EERIE', 'PCAAC'],
  ['TASTE', 'STATE', 'PPPCC'],
  ['TASTE', 'TATTY', 'CCACA'],
  ['MAMMA', 'MOMMY', 'CACCA'],
  ['MAMMA', 'AAAAA', 'ACAAC'],
  ['PAPER', 'APPLE', 'PPCAP'],
  ['APPLE', 'PAPER', 'PPCPA'],
  ['SASSY', 'ASSES', 'PPCAP'],
  ['BOOK', 'OBOE', 'PPCA'],
  ['BANANA', 'ANANAS', 'PPPPPA'],
];

describe('evaluate: duplicate-letter table', () => {
  it('has at least 25 cases', () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(25);
  });

  it.each(TABLE)('answer %s, guess %s → %s', (answer, guess, expected) => {
    expect(toFeedbackWire(evaluate(guess, answer))).toBe(expected);
  });
});

describe('evaluate: contract', () => {
  it('throws on length mismatch (caller must normalize first)', () => {
    expect(() => evaluate('ABC', 'ABCD')).toThrow(RangeError);
  });

  it('throws on empty input', () => {
    expect(() => evaluate('', '')).toThrow(RangeError);
  });
});

describe('wire format', () => {
  it('round-trips', () => {
    expect(fromFeedbackWire('CPA')).toEqual(['correct', 'present', 'absent']);
    expect(toFeedbackWire(['absent', 'present', 'correct'])).toBe('APC');
  });

  it('rejects unknown characters', () => {
    expect(() => fromFeedbackWire('CPX')).toThrow(RangeError);
  });
});

describe('isWin', () => {
  it('true only when every tile is correct', () => {
    expect(isWin(fromFeedbackWire('CCCCC'))).toBe(true);
    expect(isWin(fromFeedbackWire('CCCCP'))).toBe(false);
    expect(isWin([])).toBe(false);
  });
});

describe('evaluate: properties', () => {
  // Small alphabet forces many duplicate letters.
  const word = (length: number) =>
    fc.string({
      unit: fc.constantFrom('A', 'B', 'C', 'D', 'E'),
      minLength: length,
      maxLength: length,
    });
  const pair = fc.integer({ min: 1, max: 8 }).chain((n) => fc.tuple(word(n), word(n)));

  const count = (s: string, ch: string) => Array.from(s).filter((c) => c === ch).length;

  it('feedback length equals word length', () => {
    fc.assert(
      fc.property(pair, ([guess, answer]) => evaluate(guess, answer).length === answer.length),
    );
  });

  it('all-correct iff guess equals answer', () => {
    fc.assert(
      fc.property(pair, ([guess, answer]) => isWin(evaluate(guess, answer)) === (guess === answer)),
    );
  });

  it('correct exactly where letters match positionally', () => {
    fc.assert(
      fc.property(pair, ([guess, answer]) =>
        evaluate(guess, answer).every((f, i) => (f === 'correct') === (guess[i] === answer[i])),
      ),
    );
  });

  it('per letter, correct+present = min(count in guess, count in answer)', () => {
    fc.assert(
      fc.property(pair, ([guess, answer]) => {
        const feedback = evaluate(guess, answer);
        return Array.from(new Set(guess)).every((ch) => {
          const marked = Array.from(guess).filter(
            (c, i) => c === ch && feedback[i] !== 'absent',
          ).length;
          return marked === Math.min(count(guess, ch), count(answer, ch));
        });
      }),
    );
  });

  it('present tiles never precede an absent tile of the same letter', () => {
    // Two-pass rule: present is assigned left-to-right while letters remain.
    fc.assert(
      fc.property(pair, ([guess, answer]) => {
        const feedback = evaluate(guess, answer);
        return Array.from(guess).every((ch, i) => {
          if (feedback[i] !== 'present') return true;
          return Array.from(guess.slice(0, i)).every(
            (c, j) => c !== ch || feedback[j] !== 'absent',
          );
        });
      }),
    );
  });
});
