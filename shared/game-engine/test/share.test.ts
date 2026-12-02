import { describe, expect, it } from 'vitest';
import { fromFeedbackWire } from '../src/index.js';
import { formatShareText } from '../src/share.js';

const rows = (...wires: string[]) => wires.map(fromFeedbackWire);

describe('formatShareText', () => {
  it('formats a win with the attempt count and an emoji grid', () => {
    expect(
      formatShareText({
        title: 'Wordplay',
        puzzleLabel: '#42',
        feedback: rows('AAPAC', 'CCCCC'),
        maxAttempts: 6,
        won: true,
      }),
    ).toBe('Wordplay #42 2/6\n\n⬛⬛🟨⬛🟩\n🟩🟩🟩🟩🟩');
  });

  it('uses X for a loss', () => {
    const text = formatShareText({
      title: 'Wordplay',
      puzzleLabel: 'Practice',
      feedback: rows('AAAAA', 'PAAAA'),
      maxAttempts: 2,
      won: false,
    });
    expect(text.split('\n')[0]).toBe('Wordplay Practice X/2');
  });

  it('high-contrast palette does not rely on green/yellow', () => {
    expect(
      formatShareText({
        title: 'W',
        puzzleLabel: '1',
        feedback: rows('CPA'),
        maxAttempts: 6,
        won: false,
        highContrast: true,
      }),
    ).toBe('W 1 X/6\n\n🟧🟦⬛');
  });

  it('never contains letters from the guesses (only feedback is accepted)', () => {
    const text = formatShareText({
      title: 'Wordplay',
      puzzleLabel: '#1',
      feedback: rows('CCCCC'),
      maxAttempts: 6,
      won: true,
    });
    expect(text.split('\n').slice(1).join('')).not.toMatch(/[A-Z]/i);
  });

  it('rejects a win with no rows', () => {
    expect(() =>
      formatShareText({ title: 'W', puzzleLabel: '1', feedback: [], maxAttempts: 6, won: true }),
    ).toThrow(RangeError);
  });
});
