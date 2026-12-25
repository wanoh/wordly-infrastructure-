import type { RoomJoinAck, RoomMemberView, RoomStateView } from '@wordplay/schemas';

/**
 * Room lobby (MiniPay PRD §5 "Lobby"): what the server last said about the room, plus who
 * is connected. Ordering is `PlayClient`'s job; this only refuses to go backwards.
 */
export interface LobbyState {
  room: RoomStateView | null;
  /** Handles with a live connection to the room (presence; not stored state). */
  online: readonly string[];
}

export type LobbyAction =
  | { type: 'joined'; ack: RoomJoinAck }
  | { type: 'room'; room: RoomStateView }
  | { type: 'presence'; handle: string; connected: boolean }
  | { type: 'reset' };

export const initialLobbyState: LobbyState = { room: null, online: [] };

export function lobbyReducer(state: LobbyState, action: LobbyAction): LobbyState {
  switch (action.type) {
    case 'joined':
      if (state.room !== null && state.room.id === action.ack.room.id) {
        if (action.ack.room.seq < state.room.seq) return { ...state, online: action.ack.connected };
      }
      return { room: action.ack.room, online: action.ack.connected };
    case 'room': {
      if (state.room !== null && state.room.id === action.room.id) {
        if (action.room.seq < state.room.seq) return state;
      }
      const members = new Set(action.room.members.map((m) => m.handle));
      return { room: action.room, online: state.online.filter((h) => members.has(h)) };
    }
    case 'presence': {
      const without = state.online.filter((h) => h !== action.handle);
      return { ...state, online: action.connected ? [...without, action.handle] : without };
    }
    case 'reset':
      return initialLobbyState;
  }
}

/** Why the host cannot start yet, or null when they can (the server checks again). */
export type StartBlocker = 'not_host' | 'waiting_for_players' | 'not_ready' | 'in_match' | 'closed';

export interface LobbyView {
  me: RoomMemberView | undefined;
  isHost: boolean;
  members: readonly (RoomMemberView & { online: boolean; isMe: boolean })[];
  /** Places still free. */
  openSeats: number;
  startBlocker: StartBlocker | null;
  /** The match being played now, to go back to it. */
  matchId: string | null;
  live: boolean;
}

export function lobbyView(state: LobbyState, myHandle: string | undefined): LobbyView | null {
  const { room } = state;
  if (room === null) return null;
  const me = room.members.find((m) => m.handle === myHandle);
  const isHost = me?.role === 'host';
  const live = room.status === 'open' || room.status === 'in_match';
  let startBlocker: StartBlocker | null = null;
  if (!live) startBlocker = 'closed';
  else if (room.status === 'in_match') startBlocker = 'in_match';
  else if (!isHost) startBlocker = 'not_host';
  else if (room.members.length < room.capacity) startBlocker = 'waiting_for_players';
  else if (!room.members.every((m) => m.ready)) startBlocker = 'not_ready';
  return {
    me,
    isHost,
    members: room.members.map((m) => ({
      ...m,
      online: state.online.includes(m.handle),
      isMe: m.handle === myHandle,
    })),
    openSeats: Math.max(0, room.capacity - room.members.length),
    startBlocker,
    matchId: room.currentMatchId,
    live,
  };
}
