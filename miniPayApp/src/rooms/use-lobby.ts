'use client';

import { newIdempotencyKey } from '@wordplay/api-client';
import type { RoomView } from '@wordplay/schemas';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../api/client';
import {
  playConnection,
  useConnectionStatus,
  useOnReturn,
  usePlayEvents,
  type PlayConnection,
} from '../realtime/connection';
import { initialLobbyState, lobbyReducer } from './lobby-state';
import { alreadyInRoom, roomsProblem, type RoomsProblem } from './problems';

export type { RoomsProblem } from './problems';

/** What the rooms screen shows before or around the lobby. */
export type RoomsPhase = 'loading' | 'no_room' | 'lobby' | 'ended' | 'error';

/**
 * `/rooms` (MiniPay PRD §4, §5 "Lobby"): the player's live room over REST, then live over
 * the socket. A countdown for a new match opens the match screen.
 */
export function useLobby(myHandle: string | undefined) {
  const router = useRouter();
  const [state, dispatch] = useReducer(lobbyReducer, initialLobbyState);
  const [phase, setPhase] = useState<RoomsPhase>('loading');
  const [problem, setProblem] = useState<RoomsProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [conn, setConn] = useState<PlayConnection | null>(null);
  const createKey = useRef(newIdempotencyKey());
  const roomId = state.room?.id;

  /** Follow `room` live: join it on the socket (acks the full state and who is online). */
  const follow = useCallback(async (room: Pick<RoomView, 'id'>) => {
    const c = playConnection();
    setConn(c);
    const ack = await c.client.joinRoom(room.id);
    dispatch({ type: 'joined', ack });
    setPhase(ack.room.status === 'open' || ack.room.status === 'in_match' ? 'lobby' : 'ended');
  }, []);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      const { room } = await api().getCurrentRoom();
      if (room === null) {
        dispatch({ type: 'reset' });
        setPhase('no_room');
        return;
      }
      await follow(room);
    } catch (err) {
      setProblem(roomsProblem(err));
      setPhase('error');
    }
  }, [follow]);

  useEffect(() => {
    void load();
  }, [load]);

  usePlayEvents(conn, (event) => {
    if (roomId === undefined) return;
    if (event.type === 'room:state' && event.envelope.roomId === roomId) {
      const room = event.envelope.payload;
      dispatch({ type: 'room', room });
      if (room.status === 'closed' || room.status === 'expired') setPhase('ended');
      // Removed from the room (left on another device): nothing to show here any more.
      else if (myHandle !== undefined && !room.members.some((m) => m.handle === myHandle)) {
        void load();
      }
    }
    if (event.type === 'match:player_presence' && event.envelope.roomId === roomId) {
      const { playerHandle, connected } = event.envelope.payload;
      dispatch({ type: 'presence', handle: playerHandle, connected });
    }
    // A match is starting in this room: to the match screen.
    if (event.type === 'match:countdown' && event.envelope.roomId === roomId) {
      const id = event.envelope.matchId;
      if (id !== undefined) router.push(`/match/${id}`);
    }
  });

  // Presence after a reconnect or a return from the background: join again for the list.
  const status = useConnectionStatus(conn);
  const wasOnline = useRef(false);
  useEffect(() => {
    if (status === 'online' && !wasOnline.current && roomId !== undefined && phase === 'lobby') {
      void follow({ id: roomId }).catch(() => undefined);
    }
    wasOnline.current = status === 'online';
  }, [status, roomId, phase, follow]);
  useOnReturn(conn, () => {
    void load();
  });

  /** Runs a lobby action; failures show as a problem, never crash the screen. */
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      setProblem(null);
      try {
        await action();
      } catch (err) {
        // Already in another room: show that one, and say why.
        if (alreadyInRoom(err)) await load();
        setProblem(roomsProblem(err));
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const create = useCallback(
    (gameId: string) =>
      run(async () => {
        const room = await api().createRoom({
          body: { gameId },
          idempotencyKey: createKey.current,
        });
        createKey.current = newIdempotencyKey();
        await follow(room);
      }),
    [run, follow],
  );

  const joinByCode = useCallback(
    (code: string) =>
      run(async () => {
        await follow(await api().joinRoom({ body: { code } }));
      }),
    [run, follow],
  );

  const setReady = useCallback(
    (ready: boolean) =>
      run(async () => {
        await playConnection().client.setReady(ready);
      }),
    [run],
  );

  const start = useCallback(
    () =>
      run(async () => {
        const { matchId } = await playConnection().client.startMatch();
        router.push(`/match/${matchId}`);
      }),
    [run, router],
  );

  const leave = useCallback(
    () =>
      run(async () => {
        if (roomId === undefined) return;
        await api().leaveRoom({ params: { id: roomId } });
        dispatch({ type: 'reset' });
        setPhase('no_room');
      }),
    [run, roomId],
  );

  const close = useCallback(
    () =>
      run(async () => {
        if (roomId === undefined) return;
        await api().closeRoom({ params: { id: roomId } });
        dispatch({ type: 'reset' });
        setPhase('no_room');
      }),
    [run, roomId],
  );

  const dismissEnded = useCallback(() => {
    dispatch({ type: 'reset' });
    setPhase('no_room');
  }, []);

  return {
    state,
    phase,
    problem,
    busy,
    status,
    retry: load,
    create,
    joinByCode,
    setReady,
    start,
    leave,
    close,
    dismissEnded,
  };
}
