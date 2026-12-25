import type { RoomMemberView, RoomStateView } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  initialLobbyState,
  lobbyReducer,
  lobbyView,
  type LobbyState,
} from '../src/rooms/lobby-state';

const ROOM = '00000000-0000-4000-8000-000000000001';

const member = (handle: string, over: Partial<RoomMemberView> = {}): RoomMemberView => ({
  handle,
  nickname: null,
  avatarItemId: null,
  role: 'player',
  ready: false,
  joinedAt: '2026-12-25T10:00:00.000Z',
  ...over,
});

const room = (over: Partial<RoomStateView> = {}): RoomStateView => ({
  id: ROOM,
  gameId: 'wordplay-en-5',
  capacity: 2,
  status: 'open',
  seq: 1,
  currentMatchId: null,
  members: [member('host', { role: 'host' })],
  code: 'ABCDEF',
  inviteToken: 'x'.repeat(22),
  createdAt: '2026-12-25T10:00:00.000Z',
  expiresAt: '2026-12-25T11:00:00.000Z',
  ...over,
});

const joined = (r: RoomStateView, connected: string[] = []): LobbyState =>
  lobbyReducer(initialLobbyState, { type: 'joined', ack: { room: r, connected } });

describe('lobbyReducer', () => {
  it('takes the join ack, then newer room states only', () => {
    let s = joined(room({ seq: 3 }), ['host']);
    s = lobbyReducer(s, { type: 'room', room: room({ seq: 2, status: 'closed' }) });
    expect(s.room?.status).toBe('open');
    s = lobbyReducer(s, {
      type: 'room',
      room: room({ seq: 4, members: [member('host', { role: 'host' }), member('guest')] }),
    });
    expect(s.room?.members.map((m) => m.handle)).toEqual(['host', 'guest']);
  });

  it('keeps a newer room over an older join ack but refreshes presence', () => {
    let s = joined(room({ seq: 5 }));
    s = lobbyReducer(s, { type: 'joined', ack: { room: room({ seq: 4 }), connected: ['host'] } });
    expect(s.room?.seq).toBe(5);
    expect(s.online).toEqual(['host']);
  });

  it('tracks presence and drops it for members who left', () => {
    let s = joined(room({ members: [member('host', { role: 'host' }), member('guest')] }));
    s = lobbyReducer(s, { type: 'presence', handle: 'guest', connected: true });
    s = lobbyReducer(s, { type: 'presence', handle: 'guest', connected: true });
    expect(s.online).toEqual(['guest']);
    s = lobbyReducer(s, { type: 'room', room: room({ seq: 2 }) });
    expect(s.online).toEqual([]);
  });

  it('accepts another room outright and resets', () => {
    const s = joined(room({ seq: 9 }));
    const other = lobbyReducer(s, {
      type: 'room',
      room: room({ id: '00000000-0000-4000-8000-000000000002', seq: 1 }),
    });
    expect(other.room?.seq).toBe(1);
    expect(lobbyReducer(other, { type: 'reset' })).toEqual(initialLobbyState);
  });
});

describe('lobbyView', () => {
  const full = (ready: boolean) =>
    room({ members: [member('host', { role: 'host', ready: true }), member('guest', { ready })] });

  it('says why the host cannot start yet', () => {
    expect(lobbyView(joined(room()), 'host')?.startBlocker).toBe('waiting_for_players');
    expect(lobbyView(joined(full(false)), 'host')?.startBlocker).toBe('not_ready');
    expect(lobbyView(joined(full(true)), 'host')?.startBlocker).toBeNull();
    expect(lobbyView(joined(full(true)), 'guest')?.startBlocker).toBe('not_host');
    expect(lobbyView(joined(room({ status: 'in_match' })), 'host')?.startBlocker).toBe('in_match');
    expect(lobbyView(joined(room({ status: 'closed' })), 'host')).toMatchObject({
      startBlocker: 'closed',
      live: false,
    });
  });

  it('marks me, online members and open seats', () => {
    const v = lobbyView(joined(room({ capacity: 4 }), ['host']), 'host');
    expect(v).toMatchObject({ isHost: true, openSeats: 3, matchId: null });
    expect(v?.members[0]).toMatchObject({ isMe: true, online: true });
    expect(lobbyView(initialLobbyState, 'host')).toBeNull();
  });
});
