import { ApiError, NetworkError } from '@wordplay/api-client';
import type { GameSessionView, GuessResponse } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  gameError,
  gameReducer,
  guessNotice,
  initialGameState,
  type GameAction,
  type GameState,
} from '../src/game/state';
import { pickGame, pickLanguage } from '../src/game/use-game';

const SESSION: GameSessionView = {
  id: '0190a5c4-0000-7000-8000-000000000001',
  gameId: 'classic5',
  mode: 'daily',
  language: 'en',
  puzzleDate: '2026-12-07',
  wordLength: 5,
  maxAttempts: 6,
  status: 'active',
  guesses: [],
  attemptsLeft: 6,
  startedAt: '2026-12-07T08:00:00.000Z',
  expiresAt: '2026-12-08T00:00:00.000Z',
};
const ID = '0190a5c4-0000-7000-8000-0000000000aa';
const apiError = (code: string, details?: Record<string, unknown>) =>
  new ApiError({ code: code as never, status: 400, message: 'x', details, envelope: true });

const run = (actions: GameAction[], from: GameState = initialGameState) =>
  actions.reduce(gameReducer, from);
const typed = (word: string): GameAction[] => Array.from(word, (key) => ({ type: 'key', key }));
const loaded = (session: Partial<GameSessionView> = {}): GameAction => ({
  type: 'loaded',
  session: { ...SESSION, ...session },
});
const answer = (over: Partial<GuessResponse>): GameAction => ({
  type: 'guessed',
  response: { attemptNo: 1, feedback: 'APAAC', status: 'active', attemptsLeft: 5, ...over },
});

describe('loading', () => {
  it('rebuilds the board from the server session, never from the device', () => {
    const s = run([
      loaded({
        guesses: [{ attemptNo: 1, guess: 'CRANE', feedback: 'APAAC' }],
        attemptsLeft: 5,
      }),
    ]);
    expect(s.phase).toBe('playing');
    expect(s.rows).toEqual([
      { guess: 'CRANE', feedback: ['absent', 'present', 'absent', 'absent', 'correct'] },
    ]);
    expect(s.revealLast).toBe(false);
  });

  it.each([
    ['won', 'won'],
    ['lost', 'lost'],
    ['abandoned', 'lost'],
    ['expired', 'expired'],
  ] as const)('a %s session opens as %s', (status, phase) => {
    expect(run([loaded({ status, answer: 'CLOUD' })]).phase).toBe(phase);
  });

  it('a resync of the same active session keeps what was typed', () => {
    const s = run([loaded(), ...typed('CR'), loaded({ attemptsLeft: 6 })]);
    expect(s.current).toBe('CR');
    const other = run([loaded(), ...typed('CR'), loaded({ id: ID })]);
    expect(other.current).toBe('');
  });
});

describe('typing (optimistic, letters only)', () => {
  it('caps at the word length, upper-cases and deletes', () => {
    const s = run([loaded(), ...typed('crane'), { type: 'key', key: 'X' }]);
    expect(s.current).toBe('CRANE');
    expect(run([{ type: 'key', key: 'BACKSPACE' }], s).current).toBe('CRAN');
  });

  it('ignores digits and keys while not playing', () => {
    expect(run([loaded(), ...typed('a1')]).current).toBe('A');
    expect(run([loaded({ status: 'won' }), ...typed('A')]).current).toBe('');
  });
});

describe('submitting', () => {
  it('a short guess shakes without a server call or a used attempt', () => {
    const s = run([loaded(), ...typed('CRA'), { type: 'submit', clientGuessId: ID }]);
    expect(s.phase).toBe('playing');
    expect(s.pending).toBeNull();
    expect(s.shakeKey).toBe(1);
    expect(s.notice?.kind).toBe('not_enough_letters');
  });

  it('a full guess waits for the server; feedback comes only from its answer', () => {
    let s = run([loaded(), ...typed('CRANE'), { type: 'submit', clientGuessId: ID }]);
    expect(s.phase).toBe('submitting');
    expect(s.pending).toEqual({ guess: 'CRANE', clientGuessId: ID });
    expect(s.rows).toHaveLength(0);
    expect(run(typed('A'), s).current).toBe('CRANE'); // no typing while it is sent
    s = run([answer({})], s);
    expect(s).toMatchObject({ phase: 'playing', current: '', pending: null, revealLast: true });
    expect(s.rows[0]?.feedback).toEqual(['absent', 'present', 'absent', 'absent', 'correct']);
    expect(s.session?.attemptsLeft).toBe(5);
  });

  it('a winning answer ends the game with the answer and stats', () => {
    const stats = {
      gameId: 'classic5',
      level: 'basic' as const,
      played: 3,
      won: 3,
      currentStreak: 3,
      maxStreak: 3,
    };
    const s = run([
      loaded(),
      ...typed('CLOUD'),
      { type: 'submit', clientGuessId: ID },
      answer({ feedback: 'CCCCC', status: 'won', answer: 'CLOUD', stats }),
    ]);
    expect(s.phase).toBe('won');
    expect(s.session?.answer).toBe('CLOUD');
    expect(s.stats).toEqual(stats);
  });

  it('a refused word shakes, keeps the letters and does not use an attempt', () => {
    const s = run([
      loaded(),
      ...typed('XXXXX'),
      { type: 'submit', clientGuessId: ID },
      { type: 'refused', notice: 'not_in_word_list' },
    ]);
    expect(s).toMatchObject({ phase: 'playing', current: 'XXXXX', pending: null, shakeKey: 1 });
    expect(s.notice?.kind).toBe('not_in_word_list');
    expect(s.session?.attemptsLeft).toBe(6);
  });

  it('a lost connection keeps the guess (same id) for the resend', () => {
    let s = run([
      loaded(),
      ...typed('CRANE'),
      { type: 'submit', clientGuessId: ID },
      { type: 'connection_lost' },
    ]);
    expect(s.phase).toBe('reconnecting');
    expect(s.pending?.clientGuessId).toBe(ID);
    s = run([{ type: 'retrying' }, answer({})], s);
    expect(s.rows).toHaveLength(1);
  });

  it('an answer for a guess already on the board is not added twice', () => {
    const s = run([
      loaded({ guesses: [{ attemptNo: 1, guess: 'CRANE', feedback: 'APAAC' }], attemptsLeft: 5 }),
      ...typed('CLOUD'),
      { type: 'submit', clientGuessId: ID },
      answer({ attemptNo: 1 }),
    ]);
    expect(s.rows).toHaveLength(1);
    expect(s.phase).toBe('playing');
  });
});

describe('error mapping', () => {
  it('maps refused guesses to notices', () => {
    expect(guessNotice(apiError('NOT_IN_WORD_LIST'))).toBe('not_in_word_list');
    expect(guessNotice(apiError('INVALID_GUESS_LENGTH'))).toBe('invalid_guess');
    expect(guessNotice(apiError('SESSION_FINISHED'))).toBeNull();
    expect(guessNotice(new Error('x'))).toBeNull();
  });

  it('maps start/play failures', () => {
    expect(
      gameError(
        apiError('LIMIT_REACHED', {
          feature: 'practice.daily_limit',
          limit: 3,
          resetsAt: '2026-12-08T00:00:00.000Z',
        }),
      ),
    ).toEqual({ kind: 'limit_reached', limit: 3, resetsAt: '2026-12-08T00:00:00.000Z' });
    expect(gameError(apiError('MAINTENANCE'))).toEqual({ kind: 'unavailable' });
    expect(gameError(apiError('RATE_LIMITED'))).toEqual({ kind: 'rate_limited' });
    expect(
      gameError(new NetworkError('x', { cause: null, timedOut: true, aborted: false })),
    ).toEqual({ kind: 'offline' });
    expect(gameError(new Error('x'))).toEqual({ kind: 'unknown' });
  });
});

describe('choosing the game (server catalogue)', () => {
  const game = (id: string, modes: ('daily' | 'practice' | 'match')[], languages = ['en']) => ({
    id,
    name: id,
    wordLength: 5,
    maxAttempts: 6,
    modes,
    minTier: 'explorer' as const,
    languages,
  });

  it('takes the first game offering the mode', () => {
    const games = [game('duel', ['match']), game('classic5', ['daily', 'practice'])];
    expect(pickGame(games, 'daily')?.id).toBe('classic5');
    expect(pickGame([game('duel', ['match'])], 'practice')).toBeUndefined();
  });

  it("uses the profile language only when the game has it (else the server's default)", () => {
    const g = game('classic5', ['daily'], ['en', 'sw']);
    expect(pickLanguage(g, 'sw')).toBe('sw');
    expect(pickLanguage(g, 'fr')).toBeUndefined();
    expect(pickLanguage(g, undefined)).toBeUndefined();
  });
});
