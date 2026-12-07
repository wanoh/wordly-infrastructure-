import { ApiError, NetworkError } from '@wordplay/api-client';
import type {
  GameSessionStatus,
  GameSessionView,
  GuessResponse,
  StatsView,
} from '@wordplay/schemas';
import { parseFeedbackWire, type EvaluatedGuess, type GameKey } from '@wordplay/ui';

/** MiniPay PRD §5 game states (plus `loading`). */
export type GamePhase =
  'loading' | 'playing' | 'submitting' | 'reconnecting' | 'won' | 'lost' | 'expired' | 'error';

/** Short messages after a refused guess; the attempt is not used. */
export type GameNotice = 'not_enough_letters' | 'not_in_word_list' | 'invalid_guess';

export type GameError =
  | { kind: 'limit_reached'; limit: number | null; resetsAt: string | null }
  | { kind: 'unavailable' | 'offline' | 'rate_limited' | 'unknown' };

export interface GameState {
  phase: GamePhase;
  session: GameSessionView | null;
  /** Server-evaluated rows only (the client never evaluates, CLAUDE.md rule 1). */
  rows: EvaluatedGuess[];
  /** Letters typed for the next guess: the only optimistic state. */
  current: string;
  /** The guess on its way to the server; resent with the same id after a network loss. */
  pending: { guess: string; clientGuessId: string } | null;
  shakeKey: number;
  notice: { kind: GameNotice; seq: number } | null;
  /** Animate the newest row (a guess just answered, not a reload). */
  revealLast: boolean;
  stats: StatsView | null;
  error: GameError | null;
}

export type GameAction =
  | { type: 'loading' }
  | { type: 'loaded'; session: GameSessionView; stats?: StatsView | null }
  | { type: 'key'; key: GameKey }
  | { type: 'submit'; clientGuessId: string }
  | { type: 'guessed'; response: GuessResponse }
  | { type: 'refused'; notice: GameNotice }
  | { type: 'connection_lost' }
  | { type: 'retrying' }
  | { type: 'stats'; stats: StatsView }
  | { type: 'failed'; error: GameError };

export const initialGameState: GameState = {
  phase: 'loading',
  session: null,
  rows: [],
  current: '',
  pending: null,
  shakeKey: 0,
  notice: null,
  revealLast: false,
  stats: null,
  error: null,
};

export const ENDED: ReadonlySet<GamePhase> = new Set(['won', 'lost', 'expired']);

export function phaseFor(status: GameSessionStatus): GamePhase {
  switch (status) {
    case 'active':
      return 'playing';
    case 'won':
      return 'won';
    case 'expired':
      return 'expired';
    default:
      return 'lost'; // lost, abandoned
  }
}

const LETTER = /^\p{L}$/u;

function notify(state: GameState, kind: GameNotice): GameState {
  return {
    ...state,
    shakeKey: state.shakeKey + 1,
    notice: { kind, seq: (state.notice?.seq ?? 0) + 1 },
  };
}

export function gameReducer(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case 'loading':
      return { ...initialGameState, stats: state.stats };

    case 'loaded': {
      const { session } = action;
      const sameActive =
        state.session?.id === session.id && session.status === 'active' && state.pending === null;
      return {
        ...state,
        phase: phaseFor(session.status),
        session,
        rows: session.guesses.map((g) => ({
          guess: g.guess,
          feedback: parseFeedbackWire(g.feedback),
        })),
        // A resync keeps what the player was typing.
        current: sameActive ? state.current : '',
        pending: null,
        revealLast: false,
        stats: action.stats === undefined ? state.stats : action.stats,
        error: null,
      };
    }

    case 'key': {
      if (state.phase !== 'playing' || !state.session) return state;
      if (action.key === 'BACKSPACE')
        return { ...state, current: Array.from(state.current).slice(0, -1).join('') };
      if (!LETTER.test(action.key)) return state;
      if (Array.from(state.current).length >= state.session.wordLength) return state;
      return { ...state, current: state.current + action.key.toUpperCase() };
    }

    case 'submit': {
      if (state.phase !== 'playing' || !state.session) return state;
      if (Array.from(state.current).length < state.session.wordLength) {
        return notify(state, 'not_enough_letters');
      }
      return {
        ...state,
        phase: 'submitting',
        pending: { guess: state.current, clientGuessId: action.clientGuessId },
      };
    }

    case 'guessed': {
      const { pending, session } = state;
      if (!pending || !session) return state;
      const { response } = action;
      if (response.attemptNo <= state.rows.length)
        return { ...state, phase: phaseFor(session.status), pending: null };
      const row = { guess: pending.guess, feedback: parseFeedbackWire(response.feedback) };
      return {
        ...state,
        phase: phaseFor(response.status),
        session: {
          ...session,
          status: response.status,
          attemptsLeft: response.attemptsLeft,
          guesses: [
            ...session.guesses,
            { attemptNo: response.attemptNo, guess: pending.guess, feedback: response.feedback },
          ],
          ...(response.answer !== undefined && { answer: response.answer }),
        },
        rows: [...state.rows, row],
        current: '',
        pending: null,
        revealLast: true,
        stats: response.stats ?? state.stats,
      };
    }

    case 'refused':
      if (state.phase !== 'submitting' && state.phase !== 'reconnecting') return state;
      return notify({ ...state, phase: 'playing', pending: null }, action.notice);

    case 'connection_lost':
      return state.phase === 'submitting' ? { ...state, phase: 'reconnecting' } : state;

    case 'retrying':
      return state.phase === 'reconnecting' ? { ...state, phase: 'submitting' } : state;

    case 'stats':
      return { ...state, stats: action.stats };

    case 'failed':
      return { ...state, phase: 'error', pending: null, error: action.error };
  }
}

/** Server answer to a refused guess → a notice, or `null` if it isn't about the guess. */
export function guessNotice(err: unknown): GameNotice | null {
  if (!(err instanceof ApiError)) return null;
  if (err.code === 'NOT_IN_WORD_LIST') return 'not_in_word_list';
  if (err.code === 'INVALID_GUESS_LENGTH' || err.code === 'VALIDATION_FAILED')
    return 'invalid_guess';
  return null;
}

const asString = (v: unknown) => (typeof v === 'string' ? v : null);

/** Failures starting or playing a puzzle → what the screen explains. */
export function gameError(err: unknown): GameError {
  if (err instanceof NetworkError) return { kind: 'offline' };
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'LIMIT_REACHED': {
        const limit = err.details?.['limit'];
        return {
          kind: 'limit_reached',
          limit: typeof limit === 'number' ? limit : null,
          resetsAt: asString(err.details?.['resetsAt']),
        };
      }
      case 'MAINTENANCE':
      case 'NOT_FOUND':
        return { kind: 'unavailable' };
      case 'RATE_LIMITED':
        return { kind: 'rate_limited' };
      default:
        return { kind: 'unknown' };
    }
  }
  return { kind: 'unknown' };
}
