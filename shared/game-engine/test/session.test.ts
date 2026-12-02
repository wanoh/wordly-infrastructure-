import fc from 'fast-check';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ErrorCode } from '@wordplay/schemas';
import {
  applyGuess,
  attemptsLeft,
  createSession,
  expireSession,
  type GuessError,
  type SessionState,
} from '../src/index.js';

const ALLOWED = new Set(['CRANE', 'SLATE', 'TRACE', 'CRATE', 'ABBEY', 'BABES', 'GHOST']);
const ctx = { answer: 'CRANE', isAllowedWord: (w: string) => ALLOWED.has(w) };

const play = (state: SessionState, guess: string) => {
  const result = applyGuess(state, guess, ctx);
  if (!result.ok) throw new Error(`unexpected ${result.error}`);
  return result;
};

describe('createSession', () => {
  it('starts active with no guesses', () => {
    const s = createSession({ wordLength: 5, maxAttempts: 6 });
    expect(s).toEqual({ status: 'active', wordLength: 5, maxAttempts: 6, guesses: [] });
    expect(attemptsLeft(s)).toBe(6);
  });

  it.each([
    { wordLength: 0, maxAttempts: 6 },
    { wordLength: 5, maxAttempts: 0 },
    { wordLength: 5.5, maxAttempts: 6 },
    { wordLength: 5, maxAttempts: Number.NaN },
  ])('rejects invalid config %j', (config) => {
    expect(() => createSession(config)).toThrow(RangeError);
  });
});

describe('applyGuess', () => {
  it('records feedback and keeps the session active', () => {
    const r = play(createSession({ wordLength: 5, maxAttempts: 6 }), 'slate');
    expect(r.attemptNo).toBe(1);
    expect(r.feedback).toEqual(['absent', 'absent', 'correct', 'absent', 'correct']);
    expect(r.status).toBe('active');
    expect(r.state.guesses).toEqual([{ guess: 'SLATE', feedback: r.feedback }]);
    expect(attemptsLeft(r.state)).toBe(5);
  });

  it('wins on the exact answer', () => {
    const r1 = play(createSession({ wordLength: 5, maxAttempts: 6 }), 'trace');
    const r2 = play(r1.state, 'crane');
    expect(r2.status).toBe('won');
    expect(r2.attemptNo).toBe(2);
    expect(r2.state.status).toBe('won');
  });

  it('loses after the last attempt without solving', () => {
    let state = createSession({ wordLength: 5, maxAttempts: 2 });
    state = play(state, 'slate').state;
    const last = play(state, 'trace');
    expect(last.status).toBe('lost');
    expect(attemptsLeft(last.state)).toBe(0);
  });

  it('passes an explicit language through to normalize', () => {
    const r = applyGuess(createSession({ wordLength: 5, maxAttempts: 6 }), 'crane', {
      ...ctx,
      language: 'en',
    });
    expect(r.ok && r.status).toBe('won');
  });

  it('a win on the final attempt is a win, not a loss', () => {
    const state = play(createSession({ wordLength: 5, maxAttempts: 2 }), 'slate').state;
    expect(play(state, 'crane').status).toBe('won');
  });

  it('does not mutate the previous state', () => {
    const s0 = createSession({ wordLength: 5, maxAttempts: 6 });
    play(s0, 'slate');
    expect(s0.guesses).toEqual([]);
    expect(Object.isFrozen(s0)).toBe(true);
  });

  it.each([
    ['cr4ne', 'VALIDATION_FAILED'],
    ['cran', 'INVALID_GUESS_LENGTH'],
    ['zzzzz', 'NOT_IN_WORD_LIST'],
  ] as const)('%s → %s without consuming an attempt', (guess, error) => {
    const s = createSession({ wordLength: 5, maxAttempts: 6 });
    expect(applyGuess(s, guess, ctx)).toEqual({ ok: false, error });
    expect(attemptsLeft(s)).toBe(6);
  });

  it.each(['won', 'lost', 'expired'] as const)('rejects guesses once %s', (status) => {
    const s: SessionState = { ...createSession({ wordLength: 5, maxAttempts: 6 }), status };
    expect(applyGuess(s, 'crane', ctx)).toEqual({ ok: false, error: 'SESSION_FINISHED' });
  });

  it('throws if the answer does not fit the session (caller bug)', () => {
    const s = createSession({ wordLength: 5, maxAttempts: 6 });
    expect(() => applyGuess(s, 'crane', { ...ctx, answer: 'BOOK' })).toThrow(RangeError);
    expect(() => applyGuess(s, 'crane', { ...ctx, answer: 'crane' })).toThrow(RangeError);
  });

  it('guess errors are a subset of the API ErrorCode union', () => {
    expectTypeOf<GuessError>().toExtend<ErrorCode>();
  });
});

describe('expireSession', () => {
  it('active → expired', () => {
    expect(expireSession(createSession({ wordLength: 5, maxAttempts: 6 })).status).toBe('expired');
  });

  it('finished sessions are unchanged', () => {
    const won = play(createSession({ wordLength: 5, maxAttempts: 6 }), 'crane').state;
    expect(expireSession(won)).toBe(won);
  });
});

describe('state machine properties', () => {
  const words = [...ALLOWED];
  const guessSeq = fc.array(fc.oneof(fc.constantFrom(...words), fc.constant('qqqqq')), {
    maxLength: 12,
  });

  it('attempts never exceed max; terminal states are absorbing; win iff last guess is answer', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), guessSeq, (maxAttempts, guesses) => {
        let state = createSession({ wordLength: 5, maxAttempts });
        for (const g of guesses) {
          const before = state;
          const r = applyGuess(state, g, ctx);
          if (before.status !== 'active') {
            if (r.ok || r.error !== 'SESSION_FINISHED') return false;
            continue;
          }
          if (!r.ok) {
            if (r.error !== 'NOT_IN_WORD_LIST') return false;
            continue;
          }
          state = r.state;
          if (state.guesses.length > maxAttempts) return false;
          const last = state.guesses.at(-1);
          if ((state.status === 'won') !== (last?.guess === 'CRANE')) return false;
          if (state.status === 'lost' && state.guesses.length !== maxAttempts) return false;
        }
        return true;
      }),
    );
  });
});
