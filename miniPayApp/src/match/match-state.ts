import { NetworkError, SocketAckError, ApiError } from '@wordplay/api-client';
import type {
  MatchGuessResultPayload,
  MatchPlayerProgress,
  MatchPlayerStatus,
  MatchResultEntry,
  MatchView,
} from '@wordplay/schemas';
import { parseFeedbackWire, type EvaluatedGuess, type GameKey } from '@wordplay/ui';

/**
 * Live match (MiniPay PRD §5 "Match"). Everything shown comes from the server: snapshots
 * (`GET /v1/matches/:id`, `match:resync`), ordered socket events and guess acks. The device
 * holds only the letters being typed and the guess on its way, in memory.
 */
export type MatchPhase =
  | 'loading'
  /** Countdown before the start. */
  | 'countdown'
  | 'playing'
  | 'submitting'
  /** The guess is waiting for the connection; it is resent with the same id. */
  | 'reconnecting'
  /** My part is over (solved, failed, forfeited); others still play. */
  | 'waiting'
  | 'finished'
  | 'error';

export type MatchNotice = 'not_enough_letters' | 'not_in_word_list' | 'invalid_guess' | 'slow_down';

export type MatchError = 'not_found' | 'offline' | 'unavailable' | 'unknown';

export interface MatchState {
  phase: MatchPhase;
  view: MatchView | null;
  /** My server-evaluated rows. */
  rows: EvaluatedGuess[];
  current: string;
  pending: { guess: string; clientGuessId: string } | null;
  shakeKey: number;
  notice: { kind: MatchNotice; seq: number } | null;
  revealLast: boolean;
  /** Server clock minus client clock, from the latest event envelope (MiniPay PRD §5). */
  serverOffsetMs: number;
  /** Something arrived that only a snapshot can explain (e.g. a guess from another tab). */
  needsResync: boolean;
  error: MatchError | null;
}

export type MatchAction =
  | { type: 'snapshot'; view: MatchView }
  | { type: 'clock'; serverTime: string; receivedAt: number }
  | { type: 'countdown'; matchId: string; startsAt: string }
  | { type: 'started'; matchId: string; deadlineAt: string }
  | { type: 'key'; key: GameKey }
  | { type: 'submit'; clientGuessId: string }
  | { type: 'guessed'; matchId: string; result: MatchGuessResultPayload }
  | { type: 'progress'; matchId: string; progress: MatchPlayerProgress }
  | { type: 'ended'; matchId: string; result: MatchResultEntry[]; answer: string; at: string }
  | { type: 'refused'; notice: MatchNotice }
  | { type: 'connection_lost' }
  | { type: 'retrying' }
  | { type: 'resynced' }
  | { type: 'failed'; error: MatchError };

export const initialMatchState: MatchState = {
  phase: 'loading',
  view: null,
  rows: [],
  current: '',
  pending: null,
  shakeKey: 0,
  notice: null,
  revealLast: false,
  serverOffsetMs: 0,
  needsResync: false,
  error: null,
};

const DONE: ReadonlySet<MatchPlayerStatus> = new Set(['solved', 'failed', 'forfeited']);

/** The phase a snapshot implies (no guess in flight). */
export function phaseOf(view: MatchView): MatchPhase {
  if (view.status === 'completed' || view.status === 'aborted') return 'finished';
  if (view.status === 'pending') return 'countdown';
  return DONE.has(view.me.status) ? 'waiting' : 'playing';
}

const rowsOf = (view: MatchView): EvaluatedGuess[] =>
  view.me.guesses.map((g) => ({ guess: g.guess, feedback: parseFeedbackWire(g.feedback) }));

const LETTER = /^\p{L}$/u;

function notify(state: MatchState, kind: MatchNotice): MatchState {
  return {
    ...state,
    shakeKey: state.shakeKey + 1,
    notice: { kind, seq: (state.notice?.seq ?? 0) + 1 },
  };
}

const sameMatch = (state: MatchState, matchId: string) => state.view?.id === matchId;

function withPlayer(view: MatchView, progress: MatchPlayerProgress): MatchView {
  const known = view.players.some((p) => p.handle === progress.handle);
  return {
    ...view,
    players: known
      ? view.players.map((p) => (p.handle === progress.handle ? progress : p))
      : [...view.players, progress],
  };
}

export function matchReducer(state: MatchState, action: MatchAction): MatchState {
  switch (action.type) {
    case 'snapshot': {
      const { view } = action;
      const same = state.view?.id === view.id;
      const phase = phaseOf(view);
      // A guess still in flight is resent (same id, so the server answers from the first
      // result); unless the snapshot shows the match is no longer playable for me.
      const keepPending = same && state.pending !== null && phase === 'playing';
      return {
        ...state,
        phase: keepPending
          ? state.phase === 'reconnecting'
            ? 'reconnecting'
            : 'submitting'
          : phase,
        view,
        rows: rowsOf(view),
        current: same && phase === 'playing' ? state.current : '',
        pending: keepPending ? state.pending : null,
        revealLast: false,
        needsResync: false,
        error: null,
      };
    }

    case 'clock':
      return { ...state, serverOffsetMs: Date.parse(action.serverTime) - action.receivedAt };

    case 'countdown':
      if (!sameMatch(state, action.matchId) || state.view === null) return state;
      return { ...state, view: { ...state.view, startsAt: action.startsAt } };

    case 'started': {
      if (!sameMatch(state, action.matchId) || state.view === null) return state;
      if (state.view.status !== 'pending') return state;
      const view: MatchView = { ...state.view, status: 'active', deadlineAt: action.deadlineAt };
      return { ...state, view, phase: phaseOf(view) };
    }

    case 'key': {
      if (state.phase !== 'playing' || state.view === null) return state;
      if (action.key === 'BACKSPACE')
        return { ...state, current: Array.from(state.current).slice(0, -1).join('') };
      if (!LETTER.test(action.key)) return state;
      if (Array.from(state.current).length >= state.view.wordLength) return state;
      return { ...state, current: state.current + action.key.toUpperCase() };
    }

    case 'submit': {
      if (state.phase !== 'playing' || state.view === null) return state;
      if (Array.from(state.current).length < state.view.wordLength) {
        return notify(state, 'not_enough_letters');
      }
      return {
        ...state,
        phase: 'submitting',
        pending: { guess: state.current, clientGuessId: action.clientGuessId },
      };
    }

    case 'guessed': {
      const { view, pending } = state;
      if (view === null || !sameMatch(state, action.matchId)) return state;
      const { result } = action;
      // Already shown (a replayed id, or the event beat the ack).
      if (result.attemptNo <= state.rows.length) {
        if (pending === null) return state;
        return { ...state, pending: null, phase: phaseOf(view) };
      }
      // A guess this screen did not send (another tab): only a snapshot has its letters.
      if (pending === null || result.attemptNo !== state.rows.length + 1) {
        return { ...state, needsResync: true };
      }
      const next: MatchView = {
        ...view,
        me: {
          status: result.status,
          guesses: [
            ...view.me.guesses,
            { attemptNo: result.attemptNo, guess: pending.guess, feedback: result.feedback },
          ],
          attemptsLeft: Math.max(0, view.maxAttempts - result.attemptNo),
        },
      };
      return {
        ...state,
        view: next,
        phase: phaseOf(next),
        rows: [
          ...state.rows,
          { guess: pending.guess, feedback: parseFeedbackWire(result.feedback) },
        ],
        current: '',
        pending: null,
        revealLast: true,
      };
    }

    case 'progress':
      if (state.view === null || !sameMatch(state, action.matchId)) return state;
      return { ...state, view: withPlayer(state.view, action.progress) };

    case 'ended': {
      if (state.view === null || !sameMatch(state, action.matchId)) return state;
      const view: MatchView = {
        ...state.view,
        status: 'completed',
        endedAt: action.at,
        result: action.result,
        answer: action.answer,
      };
      return { ...state, view, phase: 'finished', pending: null, current: '' };
    }

    case 'refused':
      if (state.phase !== 'submitting' && state.phase !== 'reconnecting') return state;
      return notify({ ...state, phase: 'playing', pending: null }, action.notice);

    case 'connection_lost':
      return state.phase === 'submitting' ? { ...state, phase: 'reconnecting' } : state;

    case 'retrying':
      return state.phase === 'reconnecting' ? { ...state, phase: 'submitting' } : state;

    case 'resynced':
      return { ...state, needsResync: false };

    case 'failed':
      return { ...state, phase: 'error', pending: null, error: action.error };
  }
}

/** A refused guess → a notice (attempt not used), or null if it isn't about the guess. */
export function matchGuessNotice(err: unknown): MatchNotice | null {
  const code = err instanceof SocketAckError || err instanceof ApiError ? err.code : null;
  if (code === 'NOT_IN_WORD_LIST') return 'not_in_word_list';
  if (code === 'INVALID_GUESS_LENGTH' || code === 'VALIDATION_FAILED') return 'invalid_guess';
  if (code === 'RATE_LIMITED') return 'slow_down';
  return null;
}

/** Loading a match failed → what the screen explains. */
export function matchError(err: unknown): MatchError {
  if (err instanceof NetworkError) return 'offline';
  const code = err instanceof SocketAckError || err instanceof ApiError ? err.code : null;
  if (code === 'NOT_FOUND') return 'not_found';
  if (code === 'MAINTENANCE') return 'unavailable';
  return 'unknown';
}

/** Opponents for the strip: attempts and status only (never letters or colours). */
export function opponents(view: MatchView, myHandle: string | undefined): MatchPlayerProgress[] {
  return view.players.filter((p) => p.handle !== myHandle);
}

/** My line of the final ranking. */
export function myResult(
  view: MatchView,
  myHandle: string | undefined,
): MatchResultEntry | undefined {
  return view.result?.find((r) => r.handle === myHandle);
}
