import { parseFeedbackWire } from '@wordplay/ui';
import { describe, expect, it, vi } from 'vitest';
import { resultShareText, shareResult } from '../src/game/share';

const rows = [
  { guess: 'CRANE', feedback: parseFeedbackWire('APAAC') },
  { guess: 'CLOUD', feedback: parseFeedbackWire('CCCCC') },
];

describe('resultShareText', () => {
  it('is an emoji grid without letters or the answer', () => {
    const text = resultShareText({
      title: 'Wordplay',
      puzzleLabel: '2026-12-07',
      rows,
      maxAttempts: 6,
      won: true,
      highContrast: false,
    });
    expect(text).toBe('Wordplay 2026-12-07 2/6\n\n⬛🟨⬛⬛🟩\n🟩🟩🟩🟩🟩');
    expect(text).not.toMatch(/CRANE|CLOUD/u);
  });

  it('uses the colour-blind squares when that palette is on', () => {
    const text = resultShareText({
      title: 'Wordplay',
      puzzleLabel: 'Practice',
      rows: rows.slice(0, 1),
      maxAttempts: 6,
      won: false,
      highContrast: true,
    });
    expect(text).toBe('Wordplay Practice X/6\n\n⬛🟦⬛⬛🟧');
  });
});

describe('shareResult', () => {
  it('prefers the share sheet', async () => {
    const share = vi.fn(() => Promise.resolve());
    expect(await shareResult('t', { share })).toBe('share_sheet');
    expect(share).toHaveBeenCalledWith({ text: 't' });
  });

  it('treats a dismissed share sheet as cancelled', async () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    expect(await shareResult('t', { share: () => Promise.reject(abort) })).toBe('cancelled');
  });

  it('falls back to the clipboard, and reports when neither works', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    expect(
      await shareResult('t', {
        share: () => Promise.reject(new Error('no')),
        clipboard: { writeText },
      }),
    ).toBe('clipboard');
    expect(await shareResult('t', {})).toBe('failed');
    expect(
      await shareResult('t', {
        clipboard: { writeText: () => Promise.reject(new Error('denied')) },
      }),
    ).toBe('failed');
  });
});
