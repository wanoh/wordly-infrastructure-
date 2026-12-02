import type { TileFeedback } from '@wordplay/schemas';
import { evaluate, isWin } from './evaluate.js';
import { normalize, type Language } from './normalize.js';

export type SessionStatus = 'active' | 'won' | 'lost' | 'expired';

export interface GuessRecord {
  readonly guess: string;
  readonly feedback: readonly TileFeedback[];
}

export interface SessionState {
  readonly status: SessionStatus;
  readonly wordLength: number;
  readonly maxAttempts: number;
  readonly guesses: readonly GuessRecord[];
}

/** Reasons a guess is refused. None of them consumes an attempt. */
export type GuessError =
  'SESSION_FINISHED' | 'VALIDATION_FAILED' | 'INVALID_GUESS_LENGTH' | 'NOT_IN_WORD_LIST';

export interface GuessContext {
  /** Normalized (uppercase) answer. Supplied by the backend; never stored in state. */
  readonly answer: string;
  /** Allowed-guess lookup. Word lists live in the backend, not in this package. */
  readonly isAllowedWord: (word: string) => boolean;
  readonly language?: Language;
}

export type ApplyGuessResult =
  | {
      readonly ok: true;
      readonly state: SessionState;
      readonly attemptNo: number;
      readonly feedback: readonly TileFeedback[];
      readonly status: SessionStatus;
    }
  | { readonly ok: false; readonly error: GuessError };

const isPositiveInt = (n: number) => Number.isInteger(n) && n > 0;

export function createSession(config: {
  readonly wordLength: number;
  readonly maxAttempts: number;
}): SessionState {
  if (!isPositiveInt(config.wordLength) || !isPositiveInt(config.maxAttempts)) {
    throw new RangeError('createSession: wordLength and maxAttempts must be positive integers');
  }
  return Object.freeze({
    status: 'active',
    wordLength: config.wordLength,
    maxAttempts: config.maxAttempts,
    guesses: Object.freeze([]),
  });
}

export function attemptsLeft(state: SessionState): number {
  return state.maxAttempts - state.guesses.length;
}

/**
 * Pure transition: active --guess--> active | won | lost.
 * Invalid input and unknown words return an error and leave the state untouched.
 */
export function applyGuess(
  state: SessionState,
  rawGuess: string,
  context: GuessContext,
): ApplyGuessResult {
  if (state.status !== 'active') return { ok: false, error: 'SESSION_FINISHED' };

  const { answer } = context;
  if (answer.length !== state.wordLength || answer !== answer.toUpperCase()) {
    throw new RangeError('applyGuess: answer must be normalized and match the session length');
  }

  const normalized = normalize(rawGuess, {
    wordLength: state.wordLength,
    ...(context.language !== undefined && { language: context.language }),
  });
  if (!normalized.ok) return normalized;
  if (!context.isAllowedWord(normalized.word)) return { ok: false, error: 'NOT_IN_WORD_LIST' };

  const feedback = Object.freeze(evaluate(normalized.word, answer));
  const guesses = Object.freeze([
    ...state.guesses,
    Object.freeze({ guess: normalized.word, feedback }),
  ]);
  const status: SessionStatus = isWin(feedback)
    ? 'won'
    : guesses.length >= state.maxAttempts
      ? 'lost'
      : 'active';

  return {
    ok: true,
    state: Object.freeze({ ...state, status, guesses }),
    attemptNo: guesses.length,
    feedback,
    status,
  };
}

/** Deadline passed (match timer / session expiry). Terminal states are unchanged. */
export function expireSession(state: SessionState): SessionState {
  return state.status === 'active' ? Object.freeze({ ...state, status: 'expired' }) : state;
}
