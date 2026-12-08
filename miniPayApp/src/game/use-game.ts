'use client';

import { ApiError, newIdempotencyKey } from '@wordplay/api-client';
import type { GameSummary, SoloMode } from '@wordplay/schemas';
import type { GameKey } from '@wordplay/ui';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { api } from '../api/client';
import { track } from '../analytics/track';
import { gameKeys } from '../data/games';
import { queryClient } from '../data/query';
import { ENDED, gameError, gameReducer, guessNotice, initialGameState } from './state';

/** Resend delays after a lost connection; the last one repeats (MiniPay PRD §5 `reconnecting`). */
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];

/** The first active game offering `mode`, from the server's catalogue (config, not code). */
export function pickGame(games: readonly GameSummary[], mode: SoloMode): GameSummary | undefined {
  return games.find((g) => g.modes.includes(mode));
}

/** The player's profile language if the game has it, else the game's default (server side). */
export function pickLanguage(game: GameSummary, preferred: string | undefined): string | undefined {
  return preferred !== undefined && game.languages.includes(preferred) ? preferred : undefined;
}

function newGuessId(): string {
  return crypto.randomUUID();
}

/**
 * Drives one daily or practice puzzle against the API. Everything shown comes from server
 * responses; the device only holds what is being typed, in memory (MiniPay PRD §5).
 */
export function useGame(options: {
  mode: SoloMode;
  games: readonly GameSummary[] | undefined;
  language: string | undefined;
}) {
  const { mode, games, language } = options;
  const [state, dispatch] = useReducer(gameReducer, initialGameState);
  const startKey = useRef<string>(newIdempotencyKey());
  const attempt = useRef(0);
  const game = games ? pickGame(games, mode) : undefined;
  const gameId = game?.id;
  const sessionId = state.session?.id;

  const start = useCallback(async () => {
    if (!game) return;
    dispatch({ type: 'loading' });
    try {
      // Daily: the server returns today's session if it exists. Practice: resumes the open
      // puzzle or uses one unit of the daily allowance (same key = same answer on retry).
      const session = await api().createSession({
        body: {
          gameId: game.id,
          mode,
          ...(pickLanguage(game, language) !== undefined && {
            language: pickLanguage(game, language),
          }),
        },
        idempotencyKey: startKey.current,
      });
      const stats =
        mode === 'daily'
          ? await api()
              .getMyStats({ query: { gameId: game.id } })
              .catch(() => null)
          : null;
      dispatch({ type: 'loaded', session, stats });
      track({
        name: 'game_started',
        props: { mode, resumed: session.guesses.length > 0 || session.status !== 'active' },
      });
      if (mode === 'practice')
        void queryClient.invalidateQueries({ queryKey: gameKeys.entitlements });
    } catch (err) {
      dispatch({ type: 'failed', error: gameError(err) });
    }
  }, [game, mode, language]);

  // Start once the catalogue (and profile language) is known.
  useEffect(() => {
    if (gameId !== undefined) void start();
  }, [gameId, start]);

  /** A new puzzle (practice "Play again", or the next daily after the reset). */
  const restart = useCallback(() => {
    startKey.current = newIdempotencyKey();
    void start();
  }, [start]);

  const resync = useCallback(async () => {
    if (sessionId === undefined) return;
    try {
      dispatch({ type: 'loaded', session: await api().getSession({ params: { id: sessionId } }) });
    } catch {
      // Keep the current screen; the next action or return to the app tries again.
    }
  }, [sessionId]);

  // Send the pending guess (first try and resends keep the same clientGuessId).
  const pending = state.pending;
  const phase = state.phase;
  useEffect(() => {
    if (phase !== 'submitting' || !pending || sessionId === undefined) return;
    let cancelled = false;
    api()
      .submitGuess({
        params: { id: sessionId },
        body: { guess: pending.guess, clientGuessId: pending.clientGuessId },
      })
      .then((response) => {
        if (cancelled) return;
        attempt.current = 0;
        dispatch({ type: 'guessed', response });
        if (response.status !== 'active') {
          track({
            name: 'game_finished',
            props: {
              mode,
              result:
                response.status === 'won'
                  ? 'won'
                  : response.status === 'expired'
                    ? 'expired'
                    : 'lost',
              attempts: response.attemptNo,
            },
          });
          if (gameId !== undefined)
            void queryClient.invalidateQueries({ queryKey: gameKeys.stats(gameId) });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const notice = guessNotice(err);
        if (notice) dispatch({ type: 'refused', notice });
        else if (err instanceof ApiError && err.code === 'SESSION_FINISHED') void resync();
        else if (err instanceof ApiError) dispatch({ type: 'failed', error: gameError(err) });
        else dispatch({ type: 'connection_lost' });
      });
    return () => {
      cancelled = true;
    };
  }, [phase, pending, sessionId, mode, gameId, resync]);

  // Resend after a lost connection, backing off.
  useEffect(() => {
    if (phase !== 'reconnecting') return;
    const delay = RETRY_DELAYS_MS[Math.min(attempt.current, RETRY_DELAYS_MS.length - 1)] ?? 15000;
    attempt.current += 1;
    const timer = setTimeout(() => {
      dispatch({ type: 'retrying' });
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [phase]);

  // Back from the background (MiniPay PRD §6): resend now, or resync to catch expiry.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (phase === 'reconnecting') dispatch({ type: 'retrying' });
      else if (phase === 'playing' || ENDED.has(phase)) void resync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [phase, resync]);

  const onKey = useCallback((key: GameKey) => {
    if (key === 'ENTER') dispatch({ type: 'submit', clientGuessId: newGuessId() });
    else dispatch({ type: 'key', key });
  }, []);

  return { state, game, onKey, retry: start, restart, resync };
}
