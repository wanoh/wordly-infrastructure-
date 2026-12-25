import type { MatchView, RoomStateView } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  PlayClient,
  SeqFeed,
  SocketAckError,
  SocketValidationError,
  type PlayEvent,
  type PlaySocket,
} from '../src/index.js';

const ROOM = '0190a0b0-0000-7000-8000-000000000001';
const M1 = '0190a0b0-0000-7000-8000-0000000000a1';
const M2 = '0190a0b0-0000-7000-8000-0000000000a2';
const T = '2031-01-01T00:00:00.000Z';

describe('SeqFeed', () => {
  it('applies newer room snapshots and drops older or equal ones', () => {
    const feed = new SeqFeed();
    expect(feed.room(3)).toBe('apply');
    expect(feed.room(3)).toBe('stale');
    expect(feed.room(2)).toBe('stale');
    // room:state is a full snapshot, so a jump is fine.
    expect(feed.room(7)).toBe('apply');
  });

  it('orders match deltas: next applies, older is stale, a jump is a gap', () => {
    const feed = new SeqFeed();
    expect(feed.match(M1, 1, 'match:countdown')).toBe('apply');
    expect(feed.match(M1, 2, 'match:started')).toBe('apply');
    expect(feed.match(M1, 1, 'match:countdown')).toBe('stale');
    expect(feed.match(M1, 4, 'match:progress')).toBe('gap');
    // A gap does not advance the feed.
    expect(feed.matchSeq).toBe(2);
    expect(feed.match(M1, 3, 'match:progress')).toBe('apply');
  });

  it('lets guess_result and progress share one seq step, once each', () => {
    const feed = new SeqFeed();
    feed.match(M1, 1, 'match:countdown');
    expect(feed.match(M1, 2, 'match:progress')).toBe('apply');
    expect(feed.match(M1, 2, 'match:guess_result')).toBe('apply');
    expect(feed.match(M1, 2, 'match:guess_result')).toBe('stale');
    expect(feed.match(M1, 2, 'match:progress')).toBe('stale');
  });

  it('needs a snapshot to pick up a match mid-way, then drops what it covers', () => {
    const feed = new SeqFeed();
    expect(feed.match(M1, 5, 'match:progress')).toBe('gap');
    expect(feed.matchId).toBeUndefined();
    feed.snapshot({ id: M1, seq: 5 });
    expect(feed.match(M1, 5, 'match:guess_result')).toBe('stale');
    expect(feed.match(M1, 6, 'match:progress')).toBe('apply');
    // An older snapshot (a slow resync answer) never rewinds the feed.
    feed.snapshot({ id: M1, seq: 4 });
    expect(feed.matchSeq).toBe(6);
  });

  it('a rematch starts a new sequence; the old match goes stale', () => {
    const feed = new SeqFeed();
    feed.match(M1, 1, 'match:countdown');
    feed.match(M1, 2, 'match:started');
    expect(feed.match(M2, 1, 'match:countdown')).toBe('apply');
    expect(feed.matchId).toBe(M2);
    expect(feed.match(M1, 3, 'match:ended')).toBe('stale');
    feed.snapshot({ id: M1, seq: 9 });
    expect(feed.matchId).toBe(M2);
  });
});

// ---------------------------------------------------------------------------------------

type Ack = { ok: true; data: unknown } | { ok: false; error: { code: string } };

/** In-memory socket: the test plays the server. */
class FakeSocket implements PlaySocket {
  readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  readonly sent: { event: string; payload: unknown }[] = [];
  handlers: Record<string, (payload: unknown) => Ack | Promise<Ack>> = {};

  on(event: string, listener: (payload: unknown) => void) {
    let set = this.listeners.get(event);
    if (set === undefined) this.listeners.set(event, (set = new Set()));
    set.add(listener);
    return this;
  }

  off(event: string, listener: (payload: unknown) => void) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  timeout() {
    return {
      emitWithAck: async (event: string, payload?: unknown) => {
        this.sent.push({ event, payload });
        const handler = this.handlers[event];
        if (handler === undefined) throw new Error(`no handler for ${event}`);
        return handler(payload);
      },
    };
  }

  serverSends(event: string, payload?: unknown) {
    for (const l of this.listeners.get(event) ?? []) l(payload);
  }
}

const roomState = (seq: number, currentMatchId: string | null = null): RoomStateView => ({
  id: ROOM,
  gameId: 'wordle',
  capacity: 2,
  status: currentMatchId === null ? 'open' : 'in_match',
  seq,
  currentMatchId,
  members: [],
  createdAt: T,
  expiresAt: T,
});

const view = (id: string, seq: number): MatchView => ({
  id,
  roomId: ROOM,
  gameId: 'wordle',
  status: 'active',
  seq,
  wordLength: 5,
  maxAttempts: 6,
  startsAt: T,
  deadlineAt: T,
  players: [],
  me: { status: 'active', guesses: [], attemptsLeft: 6 },
});

const envelope = (type: string, seq: number, payload: unknown, matchId?: string) => ({
  type,
  roomId: ROOM,
  ...(matchId === undefined ? {} : { matchId }),
  seq,
  serverTime: T,
  payload,
});
const progress = (seq: number, attemptsUsed: number, matchId = M1) =>
  envelope('match:progress', seq, { playerHandle: 'p_b', attemptsUsed, status: 'active' }, matchId);

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const socket = new FakeSocket();
  const events: PlayEvent[] = [];
  const errors: unknown[] = [];
  let resyncSeq = 0;
  let resyncGate: Promise<void> = Promise.resolve();
  socket.handlers = {
    'room:join': () => ({ ok: true, data: { room: roomState(2), connected: [] } }),
    'match:resync': async (p) => {
      await resyncGate;
      return { ok: true, data: view((p as { matchId: string }).matchId, resyncSeq) };
    },
  };
  const client = new PlayClient({
    socket,
    onEvent: (e) => events.push(e),
    onError: (e) => errors.push(e),
  });
  return {
    socket,
    client,
    events,
    errors,
    setResync: (seq: number, gate: Promise<void> = Promise.resolve()) => {
      resyncSeq = seq;
      resyncGate = gate;
    },
  };
}

describe('PlayClient', () => {
  it('applies events in order, drops stale ones and resyncs on a gap', async () => {
    const { socket, client, events, setResync } = setup();
    await client.joinRoom(ROOM);
    socket.serverSends('room:state', envelope('room:state', 2, roomState(2)));
    socket.serverSends('match:countdown', envelope('match:countdown', 1, { startsAt: T }, M1));
    socket.serverSends('match:countdown', envelope('match:countdown', 1, { startsAt: T }, M1));
    socket.serverSends('match:progress', progress(3, 1));
    setResync(3);
    await flush();
    expect(events.map((e) => e.type)).toEqual(['room:state', 'match:countdown', 'match:snapshot']);
    expect(client.stats).toEqual({ applied: 3, stale: 2, gaps: 1, resyncs: 1 });
    expect(socket.sent.at(-1)).toEqual({
      event: 'match:resync',
      payload: { matchId: M1, lastSeq: 1 },
    });
    socket.serverSends('match:progress', progress(4, 2));
    expect(events.at(-1)?.type).toBe('match:progress');
  });

  it('holds match events during a resync and replays them on top of the snapshot', async () => {
    const { socket, client, events, setResync } = setup();
    let open: () => void = () => undefined;
    setResync(
      5,
      new Promise<void>((r) => {
        open = r;
      }),
    );
    const resync = client.resync(M1);
    // Same promise for a second call while the first is in flight.
    expect(client.resync(M1)).toBe(resync);
    socket.serverSends('match:progress', progress(5, 4));
    socket.serverSends('match:progress', progress(6, 5));
    open();
    await resync;
    await flush();
    expect(events.map((e) => e.type)).toEqual(['match:snapshot', 'match:progress']);
    expect(events.at(-1)).toMatchObject({ envelope: { seq: 6 } });
    expect(client.stats.stale).toBe(1);
  });

  it('joining a room mid-match resyncs that match', async () => {
    const { socket, client, events, setResync } = setup();
    socket.handlers['room:join'] = () => ({
      ok: true,
      data: { room: roomState(4, M1), connected: [] },
    });
    setResync(9);
    await client.joinRoom(ROOM);
    await flush();
    expect(events.map((e) => e.type)).toEqual(['room:state', 'match:snapshot']);
    expect(client.feed.matchSeq).toBe(9);
  });

  it('a room state naming an unknown match triggers a resync', async () => {
    const { socket, events, setResync } = setup();
    setResync(4);
    socket.serverSends('room:state', envelope('room:state', 3, roomState(3, M1)));
    await flush();
    expect(events.map((e) => e.type)).toEqual(['room:state', 'match:snapshot']);
  });

  it('after a reconnect it re-joins the room and resyncs the running match', async () => {
    const { socket, client, events, setResync } = setup();
    socket.serverSends('connect');
    await client.joinRoom(ROOM);
    socket.handlers['room:join'] = () => ({
      ok: true,
      data: { room: roomState(5, M1), connected: [] },
    });
    setResync(7);
    socket.serverSends('connect');
    await flush();
    await flush();
    expect(socket.sent.map((s) => s.event)).toEqual(['room:join', 'room:join', 'match:resync']);
    expect(events.at(-1)).toMatchObject({ type: 'match:snapshot', view: { seq: 7 } });
  });

  it('turns refused acks and malformed data into typed errors', async () => {
    const { socket, client, errors } = setup();
    socket.handlers['match:guess'] = () => ({ ok: false, error: { code: 'SESSION_FINISHED' } });
    const refused = client.guess(M1, 'CRANE', '0190a0b0-0000-7000-8000-0000000000c1');
    await expect(refused).rejects.toBeInstanceOf(SocketAckError);
    await expect(refused).rejects.toMatchObject({ code: 'SESSION_FINISHED', event: 'match:guess' });
    socket.handlers['room:ready'] = () => ({ ok: true, data: { seq: 'x' } });
    await expect(client.setReady(true)).rejects.toBeInstanceOf(SocketValidationError);
    // A malformed server event is reported, not applied.
    socket.serverSends('match:progress', { nope: true });
    expect(errors[0]).toBeInstanceOf(SocketValidationError);
    await expect(client.startMatch()).rejects.toThrow('No room joined');
    await expect(client.leaveRoom()).rejects.toThrow('No room joined');
  });

  it('room actions use the joined room, and close removes the listeners', async () => {
    const { socket, client, events } = setup();
    socket.handlers['match:start'] = () => ({ ok: true, data: { matchId: M1, startsAt: T } });
    socket.handlers['room:leave'] = () => ({ ok: true, data: { seq: 4 } });
    socket.handlers['match:guess'] = () => ({
      ok: true,
      data: { attemptNo: 1, feedback: 'CPAAA', status: 'active' },
    });
    client.markConnected();
    await client.joinRoom(ROOM);
    expect(await client.startMatch()).toEqual({ matchId: M1, startsAt: T });
    expect(await client.guess(M1, 'CRANE', '0190a0b0-0000-7000-8000-0000000000c1')).toMatchObject({
      attemptNo: 1,
    });
    socket.serverSends(
      'match:player_presence',
      envelope('match:player_presence', 2, { playerHandle: 'p_b', connected: false }),
    );
    expect(events.at(-1)?.type).toBe('match:player_presence');
    expect(await client.leaveRoom()).toEqual({ seq: 4 });
    expect(socket.sent.find((s) => s.event === 'match:start')?.payload).toEqual({ roomId: ROOM });
    client.close();
    expect([...socket.listeners.values()].every((s) => s.size === 0)).toBe(true);
  });
});
