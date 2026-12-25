import {
  MatchCountdownEnvelope,
  MatchEndedEnvelope,
  MatchGuessResultEnvelope,
  MatchGuessResultPayload,
  MatchProgressEnvelope,
  MatchStartAck,
  MatchStartedEnvelope,
  MatchView,
  PlayerPresenceEnvelope,
  RoomChangeAck,
  RoomJoinAck,
  RoomStateEnvelope,
  socketAck,
  type ErrorCode,
} from '@wordplay/schemas';
import { z } from 'zod';
import { ApiClientError } from './errors.js';

// ---------------------------------------------------------------------------------------
// Ordering (Backend PRD §8; MiniPay PRD: "ignore events with seq ≤ lastSeq")

/** What to do with an incoming event. */
export type FeedVerdict = 'apply' | 'stale' | 'gap';

/**
 * Sequence bookkeeping for one room, transport-free.
 *
 * - `room:state` is a full snapshot: apply it if its seq is newer, else it is stale.
 * - Match events are deltas on `matches.seq`. The next seq applies; an older one is stale;
 *   a jump means events were missed (`gap`): fetch a snapshot (`match:resync`) and feed it
 *   to `snapshot`. `match:guess_result` and `match:progress` share one seq step, so at the
 *   current seq a not-yet-seen event type still applies.
 * - A new match id starts a new sequence (a rematch); events of an older match are stale.
 */
export class SeqFeed {
  #roomSeq: number | undefined;
  #match: { id: string; seq: number; seen: Set<string> | 'all' } | undefined;
  readonly #retired = new Set<string>();

  /** The latest match seq applied (from events or a snapshot), if any. */
  get matchSeq(): number | undefined {
    return this.#match?.seq;
  }

  get matchId(): string | undefined {
    return this.#match?.id;
  }

  room(seq: number): FeedVerdict {
    if (this.#roomSeq !== undefined && seq <= this.#roomSeq) return 'stale';
    this.#roomSeq = seq;
    return 'apply';
  }

  match(matchId: string, seq: number, type: string): FeedVerdict {
    if (this.#retired.has(matchId)) return 'stale';
    const current = this.#match;
    if (current?.id !== matchId) {
      // A match we have not seen: it must begin at seq 1, or we joined late.
      if (seq !== 1) return 'gap';
      this.#adopt(matchId, seq, new Set([type]));
      return 'apply';
    }
    if (seq < current.seq) return 'stale';
    if (seq === current.seq) {
      if (current.seen === 'all' || current.seen.has(type)) return 'stale';
      current.seen.add(type);
      return 'apply';
    }
    if (seq > current.seq + 1) return 'gap';
    current.seq = seq;
    current.seen = new Set([type]);
    return 'apply';
  }

  /** A `match:resync` snapshot replaces everything up to and including its seq. */
  snapshot(view: { id: string; seq: number }): void {
    if (this.#retired.has(view.id)) return;
    if (this.#match?.id === view.id && this.#match.seq > view.seq) return;
    this.#adopt(view.id, view.seq, 'all');
  }

  #adopt(id: string, seq: number, seen: Set<string> | 'all') {
    if (this.#match !== undefined && this.#match.id !== id) this.#retired.add(this.#match.id);
    this.#match = { id, seq, seen };
  }
}

// ---------------------------------------------------------------------------------------
// Socket wrapper

/**
 * The part of a Socket.IO client socket this wrapper uses, so the package does not
 * depend on `socket.io-client`: pass `io(url + SOCKET_NAMESPACE, {transports: ['websocket']})`.
 */
export interface PlaySocket {
  on(event: string, listener: (payload: unknown) => void): unknown;
  off(event: string, listener: (payload: unknown) => void): unknown;
  timeout(ms: number): { emitWithAck(event: string, payload?: unknown): Promise<unknown> };
}

/** A client event was refused (`{ok: false, error: {code}}`). */
export class SocketAckError extends ApiClientError {
  override readonly name = 'SocketAckError';
  readonly code: ErrorCode;
  readonly event: string;

  constructor(event: string, code: ErrorCode) {
    super(`${event} was refused: ${code}`);
    this.event = event;
    this.code = code;
  }
}

/** A server event or ack did not match its schema. */
export class SocketValidationError extends ApiClientError {
  override readonly name = 'SocketValidationError';
  readonly event: string;

  constructor(event: string, cause: unknown) {
    super(`${event} did not match its schema`, { cause });
    this.event = event;
  }
}

const MATCH_EVENTS = {
  'match:countdown': MatchCountdownEnvelope,
  'match:started': MatchStartedEnvelope,
  'match:guess_result': MatchGuessResultEnvelope,
  'match:progress': MatchProgressEnvelope,
  'match:ended': MatchEndedEnvelope,
} as const;
type MatchEventName = keyof typeof MATCH_EVENTS;
const ANY_ACK = socketAck(z.unknown());

/** An event the app should apply, already ordered and validated. */
export type PlayEvent =
  | { type: 'room:state'; envelope: RoomStateEnvelope }
  | { type: 'match:player_presence'; envelope: PlayerPresenceEnvelope }
  | {
      [K in MatchEventName]: { type: K; envelope: z.output<(typeof MATCH_EVENTS)[K]> };
    }[MatchEventName]
  /** Replace all local match state with this (after a gap, a reconnect or on request). */
  | { type: 'match:snapshot'; view: MatchView };

export interface PlayClientOptions {
  socket: PlaySocket;
  onEvent: (event: PlayEvent) => void;
  /** Failures the app did not ask for (a background resync or re-join). */
  onError?: (err: unknown) => void;
  ackTimeoutMs?: number;
}

/** Counters for tests and telemetry. */
export interface PlayStats {
  applied: number;
  stale: number;
  gaps: number;
  resyncs: number;
}

/**
 * Typed `/play` client: acks parsed into data or `SocketAckError`, server events validated
 * and ordered by `SeqFeed`. On a gap it resyncs by itself; after a reconnect it re-joins
 * the room and resyncs the running match. Match events that arrive while a resync is in
 * flight are held and replayed against the snapshot.
 */
export class PlayClient {
  readonly feed = new SeqFeed();
  readonly stats: PlayStats = { applied: 0, stale: 0, gaps: 0, resyncs: 0 };
  readonly #o: PlayClientOptions;
  readonly #timeout: number;
  readonly #listeners: [string, (payload: unknown) => void][] = [];
  #roomId: string | undefined;
  #resyncing: Promise<MatchView> | undefined;
  #held: { type: MatchEventName; envelope: z.output<(typeof MATCH_EVENTS)[MatchEventName]> }[] = [];
  #connects = 0;

  constructor(options: PlayClientOptions) {
    this.#o = options;
    this.#timeout = options.ackTimeoutMs ?? 10_000;
    this.#listen('room:state', (raw) => {
      const envelope = this.#parse('room:state', RoomStateEnvelope, raw);
      if (envelope !== undefined) this.#onRoomState(envelope);
    });
    this.#listen('match:player_presence', (raw) => {
      // Presence is not stored state and does not advance the seq: always current.
      const envelope = this.#parse('match:player_presence', PlayerPresenceEnvelope, raw);
      if (envelope !== undefined) this.#emit({ type: 'match:player_presence', envelope });
    });
    for (const type of Object.keys(MATCH_EVENTS) as MatchEventName[]) {
      this.#listen(type, (raw) => {
        const envelope = this.#parse(type, MATCH_EVENTS[type], raw);
        if (envelope !== undefined) this.#onMatchEvent(type, envelope);
      });
    }
    this.#listen('connect', () => {
      // Socket.IO fires `connect` again after every reconnection.
      if (this.#connects++ === 0 || this.#roomId === undefined) return;
      const roomId = this.#roomId;
      void this.joinRoom(roomId)
        .then(({ room }) => {
          const matchId = room.currentMatchId ?? this.feed.matchId;
          if (matchId !== undefined) return this.resync(matchId);
          return undefined;
        })
        .catch((err: unknown) => this.#o.onError?.(err));
    });
  }

  /** Call when the socket is already connected at construction (counts as the first). */
  markConnected(): void {
    this.#connects = Math.max(this.#connects, 1);
  }

  async joinRoom(roomId: string): Promise<RoomJoinAck> {
    const ack = await this.#send('room:join', { roomId }, RoomJoinAck);
    this.#roomId = roomId;
    this.#onRoomState({
      type: 'room:state',
      roomId,
      seq: ack.room.seq,
      serverTime: new Date().toISOString(),
      payload: ack.room,
    });
    return ack;
  }

  setReady(ready: boolean): Promise<RoomChangeAck> {
    return this.#send('room:ready', { ready }, RoomChangeAck);
  }

  async leaveRoom(): Promise<RoomChangeAck> {
    const roomId = this.#roomId;
    if (roomId === undefined) throw new Error('No room joined');
    const ack = await this.#send('room:leave', { roomId }, RoomChangeAck);
    this.#roomId = undefined;
    return ack;
  }

  startMatch(): Promise<MatchStartAck> {
    const roomId = this.#roomId;
    if (roomId === undefined) return Promise.reject(new Error('No room joined'));
    return this.#send('match:start', { roomId }, MatchStartAck);
  }

  /** Reuse `clientGuessId` when retrying the same guess (after a timeout or reconnect). */
  guess(matchId: string, guess: string, clientGuessId: string): Promise<MatchGuessResultPayload> {
    return this.#send('match:guess', { matchId, guess, clientGuessId }, MatchGuessResultPayload);
  }

  /** Fetches the authoritative snapshot and emits it as `match:snapshot`. */
  resync(matchId: string): Promise<MatchView> {
    if (this.#resyncing !== undefined) return this.#resyncing;
    this.stats.resyncs++;
    const lastSeq = this.feed.matchId === matchId ? (this.feed.matchSeq ?? 0) : 0;
    const run = this.#send('match:resync', { matchId, lastSeq }, MatchView)
      .then((view) => {
        this.feed.snapshot(view);
        this.#emit({ type: 'match:snapshot', view });
        return view;
      })
      .finally(() => {
        this.#resyncing = undefined;
        const held = this.#held;
        this.#held = [];
        for (const h of held) this.#onMatchEvent(h.type, h.envelope);
      });
    this.#resyncing = run;
    return run;
  }

  /** Removes this client's listeners from the socket. */
  close(): void {
    for (const [event, listener] of this.#listeners) this.#o.socket.off(event, listener);
    this.#listeners.length = 0;
  }

  // -------------------------------------------------------------------------------------

  #onMatchEvent(
    type: MatchEventName,
    envelope: z.output<(typeof MATCH_EVENTS)[MatchEventName]>,
  ): void {
    if (this.#resyncing !== undefined) {
      this.#held.push({ type, envelope });
      return;
    }
    const matchId = envelope.matchId;
    if (matchId === undefined) return;
    const verdict = this.feed.match(matchId, envelope.seq, type);
    if (verdict === 'stale') {
      this.stats.stale++;
      return;
    }
    if (verdict === 'gap') {
      this.stats.gaps++;
      this.#backgroundResync(matchId);
      return;
    }
    this.#emit({ type, envelope } as PlayEvent);
  }

  #onRoomState(envelope: RoomStateEnvelope): void {
    if (this.feed.room(envelope.seq) === 'stale') {
      this.stats.stale++;
      return;
    }
    this.#emit({ type: 'room:state', envelope });
    // A match is running that we have not followed (it began unseen, or the app reloaded).
    const matchId = envelope.payload.currentMatchId;
    if (matchId !== null && this.feed.matchId !== matchId) this.#backgroundResync(matchId);
  }

  #backgroundResync(matchId: string): void {
    this.resync(matchId).catch((err: unknown) => this.#o.onError?.(err));
  }

  #emit(event: PlayEvent): void {
    if (event.type !== 'match:player_presence') this.stats.applied++;
    this.#o.onEvent(event);
  }

  #listen(event: string, listener: (payload: unknown) => void): void {
    this.#o.socket.on(event, listener);
    this.#listeners.push([event, listener]);
  }

  #parse<S extends z.ZodType>(event: string, schema: S, raw: unknown): z.output<S> | undefined {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    this.#o.onError?.(new SocketValidationError(event, parsed.error));
    return undefined;
  }

  async #send<S extends z.ZodType>(event: string, payload: unknown, data: S): Promise<z.output<S>> {
    const raw = await this.#o.socket.timeout(this.#timeout).emitWithAck(event, payload);
    const ack = ANY_ACK.safeParse(raw);
    if (!ack.success) throw new SocketValidationError(event, ack.error);
    if (!ack.data.ok) throw new SocketAckError(event, ack.data.error.code);
    const parsed = data.safeParse(ack.data.data);
    if (!parsed.success) throw new SocketValidationError(event, parsed.error);
    return parsed.data;
  }
}
