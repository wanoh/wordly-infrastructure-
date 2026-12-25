import { ApiError, NetworkError, SocketAckError } from '@wordplay/api-client';
import type { MatchView } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  initialMatchState,
  matchError,
  matchGuessNotice,
  matchReducer,
  myResult,
  opponents,
  phaseOf,
  type MatchAction,
  type MatchState,
} from '../src/match/match-state';

const MATCH = '00000000-0000-4000-8000-0000000000aa';

const view = (over: Partial<MatchView> = {}): MatchView => ({
  id: MATCH,
  roomId: '00000000-0000-4000-8000-000000000001',
  gameId: 'wordplay-en-5',
  status: 'active',
  seq: 3,
  wordLength: 5,
  maxAttempts: 6,
  startsAt: '2026-12-25T10:00:00.000Z',
  deadlineAt: '2026-12-25T10:05:00.000Z',
  players: [
    { handle: 'me', attemptsUsed: 0, status: 'active' },
    { handle: 'them', attemptsUsed: 0, status: 'active' },
  ],
  me: { status: 'active', guesses: [], attemptsLeft: 6 },
  ...over,
});

const run = (actions: MatchAction[], from: MatchState = initialMatchState) =>
  actions.reduce(matchReducer, from);

const typed = (word: string): MatchAction[] =>
  Array.from(word).map((key): MatchAction => ({ type: 'key', key }));

describe('phaseOf', () => {
  it('maps a snapshot to a phase', () => {
    expect(phaseOf(view({ status: 'pending' }))).toBe('countdown');
    expect(phaseOf(view())).toBe('playing');
    expect(phaseOf(view({ me: { status: 'solved', guesses: [], attemptsLeft: 5 } }))).toBe(
      'waiting',
    );
    expect(phaseOf(view({ status: 'completed' }))).toBe('finished');
    expect(phaseOf(view({ status: 'aborted' }))).toBe('finished');
  });
});

describe('matchReducer', () => {
  it('types, submits and shows the server result', () => {
    let s = run([{ type: 'snapshot', view: view() }, ...typed('crane'), { type: 'key', key: 'X' }]);
    expect(s.current).toBe('CRANE');
    s = run([{ type: 'submit', clientGuessId: 'g1' }], s);
    expect(s).toMatchObject({
      phase: 'submitting',
      pending: { guess: 'CRANE', clientGuessId: 'g1' },
    });
    // Typing is ignored while the guess is on its way.
    expect(run([{ type: 'key', key: 'BACKSPACE' }], s).current).toBe('CRANE');
    s = run(
      [
        {
          type: 'guessed',
          matchId: MATCH,
          result: { attemptNo: 1, feedback: 'CPAAA', status: 'active' },
        },
      ],
      s,
    );
    expect(s).toMatchObject({ phase: 'playing', current: '', pending: null, revealLast: true });
    expect(s.rows).toEqual([
      { guess: 'CRANE', feedback: ['correct', 'present', 'absent', 'absent', 'absent'] },
    ]);
    expect(s.view?.me.attemptsLeft).toBe(5);
  });

  it('refuses a short guess with a notice and no attempt used', () => {
    const s = run([
      { type: 'snapshot', view: view() },
      ...typed('cra'),
      { type: 'submit', clientGuessId: 'g' },
    ]);
    expect(s).toMatchObject({
      phase: 'playing',
      pending: null,
      notice: { kind: 'not_enough_letters' },
    });
    expect(s.shakeKey).toBe(1);
  });

  it('gives the guess back on a word-list refusal', () => {
    const s = run([
      { type: 'snapshot', view: view() },
      ...typed('zzzzz'),
      { type: 'submit', clientGuessId: 'g' },
      { type: 'refused', notice: 'not_in_word_list' },
    ]);
    expect(s).toMatchObject({
      phase: 'playing',
      current: 'ZZZZZ',
      pending: null,
      notice: { kind: 'not_in_word_list' },
    });
  });

  it('keeps the guess across a lost connection and a snapshot, to resend it', () => {
    let s = run([
      { type: 'snapshot', view: view() },
      ...typed('crane'),
      { type: 'submit', clientGuessId: 'g1' },
      { type: 'connection_lost' },
    ]);
    expect(s.phase).toBe('reconnecting');
    s = run([{ type: 'snapshot', view: view({ seq: 4 }) }, { type: 'retrying' }], s);
    expect(s).toMatchObject({ phase: 'submitting', pending: { clientGuessId: 'g1' } });
  });

  it('drops the pending guess when the snapshot already has it', () => {
    const answered = view({
      me: {
        status: 'active',
        guesses: [{ attemptNo: 1, guess: 'CRANE', feedback: 'AAAAA' }],
        attemptsLeft: 5,
      },
    });
    let s = run([
      { type: 'snapshot', view: view() },
      ...typed('crane'),
      { type: 'submit', clientGuessId: 'g1' },
      { type: 'snapshot', view: answered },
    ]);
    // Still pending: the resend gets the stored result, which is then a no-op…
    s = run(
      [
        {
          type: 'guessed',
          matchId: MATCH,
          result: { attemptNo: 1, feedback: 'AAAAA', status: 'active' },
        },
      ],
      s,
    );
    expect(s).toMatchObject({ phase: 'playing', pending: null });
    expect(s.rows).toHaveLength(1);
  });

  it('asks for a snapshot when a guess it did not send arrives', () => {
    const s = run([
      { type: 'snapshot', view: view() },
      {
        type: 'guessed',
        matchId: MATCH,
        result: { attemptNo: 1, feedback: 'AAAAA', status: 'active' },
      },
    ]);
    expect(s.needsResync).toBe(true);
    expect(s.rows).toHaveLength(0);
    expect(run([{ type: 'resynced' }], s).needsResync).toBe(false);
  });

  it('ignores events of another match', () => {
    const s = run([{ type: 'snapshot', view: view() }]);
    const other = '00000000-0000-4000-8000-0000000000bb';
    expect(
      run(
        [
          {
            type: 'progress',
            matchId: other,
            progress: { handle: 'them', attemptsUsed: 3, status: 'active' },
          },
          {
            type: 'ended',
            matchId: other,
            result: [],
            answer: 'CRANE',
            at: '2026-12-25T10:01:00.000Z',
          },
        ],
        s,
      ),
    ).toBe(s);
  });

  it('starts, shows opponent progress and ends with the result', () => {
    let s = run([
      { type: 'snapshot', view: view({ status: 'pending' }) },
      { type: 'started', matchId: MATCH, deadlineAt: '2026-12-25T10:06:00.000Z' },
      {
        type: 'progress',
        matchId: MATCH,
        progress: { handle: 'them', attemptsUsed: 2, status: 'solved' },
      },
    ]);
    expect(s).toMatchObject({
      phase: 'playing',
      view: { status: 'active', deadlineAt: '2026-12-25T10:06:00.000Z' },
    });
    expect(opponents(s.view ?? view(), 'me')).toEqual([
      { handle: 'them', attemptsUsed: 2, status: 'solved' },
    ]);
    s = run(
      [
        {
          type: 'ended',
          matchId: MATCH,
          answer: 'CRANE',
          at: '2026-12-25T10:02:00.000Z',
          result: [
            {
              handle: 'them',
              rank: 1,
              attempts: 2,
              solvedAt: '2026-12-25T10:01:00.000Z',
              status: 'solved',
            },
            { handle: 'me', rank: 2, attempts: 0, solvedAt: null, status: 'failed' },
          ],
        },
      ],
      s,
    );
    expect(s).toMatchObject({ phase: 'finished', view: { status: 'completed', answer: 'CRANE' } });
    expect(myResult(s.view ?? view(), 'me')?.rank).toBe(2);
  });

  it('turns an envelope serverTime into a clock offset', () => {
    const s = run([
      {
        type: 'clock',
        serverTime: '2026-12-25T10:00:02.000Z',
        receivedAt: Date.parse('2026-12-25T10:00:00.000Z'),
      },
    ]);
    expect(s.serverOffsetMs).toBe(2000);
  });
});

describe('error mapping', () => {
  const api = (code: ConstructorParameters<typeof ApiError>[0]['code']) =>
    new ApiError({ code, status: 400, message: code, envelope: true });

  it('maps refused guesses to notices', () => {
    expect(matchGuessNotice(new SocketAckError('match:guess', 'NOT_IN_WORD_LIST'))).toBe(
      'not_in_word_list',
    );
    expect(matchGuessNotice(new SocketAckError('match:guess', 'INVALID_GUESS_LENGTH'))).toBe(
      'invalid_guess',
    );
    expect(matchGuessNotice(new SocketAckError('match:guess', 'RATE_LIMITED'))).toBe('slow_down');
    expect(matchGuessNotice(new SocketAckError('match:guess', 'SESSION_FINISHED'))).toBeNull();
    expect(matchGuessNotice(new Error('timed out'))).toBeNull();
  });

  it('maps load failures', () => {
    expect(matchError(api('NOT_FOUND'))).toBe('not_found');
    expect(matchError(api('MAINTENANCE'))).toBe('unavailable');
    expect(
      matchError(new NetworkError('offline', { cause: null, timedOut: false, aborted: false })),
    ).toBe('offline');
    expect(matchError(new Error('x'))).toBe('unknown');
  });
});
