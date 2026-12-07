import { describe, expect, it } from 'vitest';
import {
  cx,
  defaultDuration,
  fill,
  formatCountdown,
  formatPriceMinor,
  isoDuration,
  keyFromEvent,
  keyStates,
  MAX_TOASTS,
  parseFeedbackWire,
  remainingMs,
  toastReducer,
  type ToastItem,
} from '../src/index.js';

describe('parseFeedbackWire', () => {
  it('decodes C/P/A', () => {
    expect(parseFeedbackWire('CPA')).toEqual(['correct', 'present', 'absent']);
  });
  it('rejects anything else', () => {
    expect(() => parseFeedbackWire('CX')).toThrow(/invalid feedback/);
  });
});

describe('keyStates', () => {
  it('keeps the best state per letter across guesses (correct > present > absent)', () => {
    const states = keyStates([
      { guess: 'crane', feedback: parseFeedbackWire('APAAA') },
      { guess: 'ROBOT', feedback: parseFeedbackWire('CAAAA') },
      { guess: 'RRRRR', feedback: parseFeedbackWire('AAAAA') },
    ]);
    expect(states).toMatchObject({ C: 'absent', R: 'correct', A: 'absent', O: 'absent' });
  });
  it('a duplicate letter takes its best evaluation', () => {
    expect(keyStates([{ guess: 'EERIE', feedback: parseFeedbackWire('AAAAC') }])['E']).toBe(
      'correct',
    );
  });
});

describe('countdown maths', () => {
  it('uses the server clock offset and never goes negative', () => {
    expect(remainingMs(10_000, 4_000, 1_000)).toBe(5_000);
    expect(remainingMs(10_000, 12_000)).toBe(0);
  });
  it('formats with rounding up', () => {
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(1)).toBe('0:01');
    expect(formatCountdown(59_001)).toBe('1:00');
    expect(formatCountdown(3_600_000)).toBe('1:00:00');
    expect(formatCountdown(26 * 3_600_000 + 61_000)).toBe('26:01:01');
    expect(isoDuration(3_725_000)).toBe('PT1H2M5S');
  });
});

describe('formatPriceMinor', () => {
  it('formats cents as currency', () => {
    expect(formatPriceMinor(299)).toBe('$2.99');
    expect(formatPriceMinor(300)).toBe('$3.00');
    expect(formatPriceMinor(123456)).toBe('$1,234.56');
    expect(formatPriceMinor(299, { locale: 'fr' })).toMatch(/^2,99\s\$US$/u);
  });
  it('refuses fractional or negative cents', () => {
    expect(() => formatPriceMinor(2.5)).toThrow(RangeError);
    expect(() => formatPriceMinor(-1)).toThrow(RangeError);
  });
});

describe('keyFromEvent', () => {
  const alphabet = new Set(Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
  it.each([
    [{ key: 'a' }, 'A'],
    [{ key: 'Z' }, 'Z'],
    [{ key: 'Enter' }, 'ENTER'],
    [{ key: 'Backspace' }, 'BACKSPACE'],
    [{ key: 'Backspace', repeat: true }, 'BACKSPACE'],
  ])('%o → %s', (event, expected) => {
    expect(keyFromEvent(event, alphabet)).toBe(expected);
  });
  it.each([
    [{ key: 'a', ctrlKey: true }],
    [{ key: 'r', metaKey: true }],
    [{ key: 'a', altKey: true }],
    [{ key: 'a', repeat: true }],
    [{ key: 'Enter', repeat: true }],
    [{ key: 'Shift' }],
    [{ key: '1' }],
    [{ key: 'é' }],
    [{ key: 'a', target: { tagName: 'INPUT' } }],
    [{ key: 'Enter', target: { tagName: 'DIV', isContentEditable: true } }],
  ])('ignores %o', (event) => {
    expect(keyFromEvent(event, alphabet)).toBeNull();
  });
});

describe('toastReducer', () => {
  const toast = (id: number): ToastItem => ({
    id,
    message: `m${String(id)}`,
    tone: 'info',
    durationMs: 1,
  });
  it(`keeps the newest ${String(MAX_TOASTS)}`, () => {
    let state: ToastItem[] = [];
    for (let i = 1; i <= 5; i++) state = toastReducer(state, { type: 'show', toast: toast(i) });
    expect(state.map((t) => t.id)).toEqual([3, 4, 5]);
    expect(toastReducer(state, { type: 'dismiss', id: 4 }).map((t) => t.id)).toEqual([3, 5]);
  });
  it('gives errors longer on screen', () => {
    expect(defaultDuration('error')).toBeGreaterThan(defaultDuration('info'));
  });
});

describe('cx / fill', () => {
  it('joins and fills', () => {
    expect(cx('a', false, null, undefined, 'b')).toBe('a b');
    expect(fill('Guess {n} of {total} {x}', { n: 1, total: 6 })).toBe('Guess 1 of 6 {x}');
  });
});
