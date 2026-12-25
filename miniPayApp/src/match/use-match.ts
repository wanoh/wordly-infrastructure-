'use client';

import { SocketAckError } from '@wordplay/api-client';
import type { RoomMemberView } from '@wordplay/schemas';
import type { GameKey } from '@wordplay/ui';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../api/client';
import {
  playConnection,
  useConnectionStatus,
  useOnReturn,
  usePlayEvents,
  type PlayConnection,
} from '../realtime/connection';
import { initialMatchState, matchError, matchGuessNotice, matchReducer } from './match-state';

/** Resend delays when an ack does not come although the socket looks connected. */
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];

/**
 * Drives `/match/[id]`: REST snapshot first (works for a finished match too), then the
 * room on the socket for events, names and presence. Guesses go over the socket with a
 * stable `clientGuessId`, so a resend after a lost connection never costs an attempt.
 */
export function useMatch(matchId: string | null) {
  const [state, dispatch] = useReducer(matchReducer, initialMatchState);
  const [conn, setConn] = useState<PlayConnection | null>(null);
  const [members, setMembers] = useState<readonly RoomMemberView[]>([]);
  const [online, setOnline] = useState<readonly string[]>([]);
  const attempt = useRef(0);
  const status = useConnectionStatus(conn);
  const roomId = state.view?.roomId;

  const load = useCallback(async () => {
    if (matchId === null) return;
    try {
      const view = await api().getMatch({ params: { id: matchId } });
      dispatch({ type: 'snapshot', view });
      // Live updates and names come from the room, also after the match (rematch).
      const c = playConnection();
      setConn(c);
      const ack = await c.client.joinRoom(view.roomId).catch(() => null);
      if (ack !== null) {
        setMembers(ack.room.members);
        setOnline(ack.connected);
      }
    } catch (err) {
      dispatch({ type: 'failed', error: matchError(err) });
    }
  }, [matchId]);

  useEffect(() => {
    void load();
  }, [load]);

  const resync = useCallback(async () => {
    if (matchId === null || conn === null) return;
    try {
      // Emitted as a `match:snapshot` event too; applied by the listener below.
      await conn.client.resync(matchId);
    } catch {
      // The next reconnect or return to the app tries again.
    }
  }, [conn, matchId]);

  usePlayEvents(conn, (event, receivedAt) => {
    if (event.type === 'match:snapshot') {
      if (event.view.id === matchId) dispatch({ type: 'snapshot', view: event.view });
      return;
    }
    if (event.envelope.roomId !== roomId) return;
    dispatch({ type: 'clock', serverTime: event.envelope.serverTime, receivedAt });
    switch (event.type) {
      case 'room:state':
        setMembers(event.envelope.payload.members);
        return;
      case 'match:player_presence': {
        const { playerHandle, connected } = event.envelope.payload;
        setOnline((list) => {
          const without = list.filter((h) => h !== playerHandle);
          return connected ? [...without, playerHandle] : without;
        });
        return;
      }
      default:
        break;
    }
    const id = event.envelope.matchId;
    if (id === undefined || id !== matchId) return;
    switch (event.type) {
      case 'match:countdown':
        dispatch({ type: 'countdown', matchId: id, startsAt: event.envelope.payload.startsAt });
        return;
      case 'match:started':
        dispatch({ type: 'started', matchId: id, deadlineAt: event.envelope.payload.deadlineAt });
        return;
      case 'match:guess_result':
        dispatch({ type: 'guessed', matchId: id, result: event.envelope.payload });
        return;
      case 'match:progress': {
        const p = event.envelope.payload;
        dispatch({
          type: 'progress',
          matchId: id,
          progress: { handle: p.playerHandle, attemptsUsed: p.attemptsUsed, status: p.status },
        });
        return;
      }
      case 'match:ended':
        dispatch({
          type: 'ended',
          matchId: id,
          result: event.envelope.payload.result,
          answer: event.envelope.payload.answer,
          at: event.envelope.serverTime,
        });
        return;
    }
  });

  // Something only a snapshot explains (a guess from another tab).
  useEffect(() => {
    if (!state.needsResync) return;
    dispatch({ type: 'resynced' });
    void resync();
  }, [state.needsResync, resync]);

  // Send the pending guess (resends keep the same clientGuessId).
  const { phase, pending } = state;
  useEffect(() => {
    if (phase !== 'submitting' || pending === null || matchId === null || conn === null) return;
    let cancelled = false;
    conn.client
      .guess(matchId, pending.guess, pending.clientGuessId)
      .then((result) => {
        if (cancelled) return;
        attempt.current = 0;
        dispatch({ type: 'guessed', matchId, result });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const notice = matchGuessNotice(err);
        if (notice !== null) dispatch({ type: 'refused', notice });
        else if (err instanceof SocketAckError && err.code === 'SESSION_FINISHED') void resync();
        else if (err instanceof SocketAckError && err.code === 'CONFLICT') void resync();
        else dispatch({ type: 'connection_lost' });
      });
    return () => {
      cancelled = true;
    };
  }, [phase, pending, matchId, conn, resync]);

  // Resend once the socket is back, or after a backoff if it never dropped.
  useEffect(() => {
    if (phase !== 'reconnecting') return undefined;
    if (status === 'online') {
      const delay = RETRY_DELAYS_MS[Math.min(attempt.current, RETRY_DELAYS_MS.length - 1)] ?? 15000;
      attempt.current += 1;
      const timer = setTimeout(() => {
        dispatch({ type: 'retrying' });
      }, delay);
      return () => {
        clearTimeout(timer);
      };
    }
    return undefined;
  }, [phase, status]);

  // MiniPay PRD §5: back from the background → resync (and resend a guess in flight).
  useOnReturn(conn, () => {
    if (state.phase === 'reconnecting') dispatch({ type: 'retrying' });
    if (state.phase !== 'finished' && state.phase !== 'error') void resync();
  });

  const onKey = useCallback((key: GameKey) => {
    if (key === 'ENTER') dispatch({ type: 'submit', clientGuessId: crypto.randomUUID() });
    else dispatch({ type: 'key', key });
  }, []);

  /** Ready for the next match in the same room; the host starts it from the lobby. */
  const rematch = useCallback(async () => {
    if (conn === null) return false;
    try {
      await conn.client.setReady(true);
      return true;
    } catch {
      return false;
    }
  }, [conn]);

  return { state, members, online, status, onKey, retry: load, rematch };
}
