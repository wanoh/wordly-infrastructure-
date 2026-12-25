import { z } from 'zod';
import { ErrorCode } from './errors.js';
import { IsoDateTime, Uuid } from './primitives.js';
import {
  MatchCountdownPayload,
  MatchEndedPayload,
  MatchGuessResultPayload,
  MatchProgressPayload,
  MatchStartedPayload,
} from './matches.js';
import { RoomStateView } from './rooms.js';

/** Socket.IO namespace for rooms and matches (Backend PRD §8). */
export const SOCKET_NAMESPACE = '/play';

/** Backend PRD §8: client → server events on namespace `/play`. */
export const SOCKET_CLIENT_EVENTS = [
  'room:join',
  'room:ready',
  'match:start',
  'match:guess',
  'match:resync',
  'room:leave',
] as const;
export const SocketClientEventName = z.enum(SOCKET_CLIENT_EVENTS);
export type SocketClientEventName = z.output<typeof SocketClientEventName>;

/** Backend PRD §8: server → client events. */
export const SOCKET_SERVER_EVENTS = [
  'room:state',
  'match:countdown',
  'match:started',
  'match:guess_result',
  'match:progress',
  'match:player_presence',
  'match:ended',
] as const;
export const SocketServerEventName = z.enum(SOCKET_SERVER_EVENTS);
export type SocketServerEventName = z.output<typeof SocketServerEventName>;

/** Envelope for every server event: `{type, roomId, matchId?, seq, serverTime, payload}`. */
export function socketEnvelope<P extends z.ZodType>(payload: P) {
  return z.object({
    type: SocketServerEventName,
    roomId: Uuid,
    matchId: Uuid.optional(),
    seq: z.number().int().nonnegative(),
    serverTime: IsoDateTime,
    payload,
  });
}

/** Ack for client events: `{ok: true, data} | {ok: false, error: {code}}`. */
export function socketAck<D extends z.ZodType>(data: D) {
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: z.object({ code: ErrorCode }) }),
  ]);
}

// ---------------------------------------------------------------------------------------
// Room events (M4-2). Match payloads live in matches.ts; their envelopes are below.

/** `room:join {roomId}`: the player must already be a member (joined over REST). */
export const RoomJoinEvent = z.strictObject({ roomId: Uuid });
export type RoomJoinEvent = z.output<typeof RoomJoinEvent>;

/** `room:ready {ready}` for the room this socket has joined. */
export const RoomReadyEvent = z.strictObject({ ready: z.boolean() });
export type RoomReadyEvent = z.output<typeof RoomReadyEvent>;

/** `room:leave {roomId}`: leaves the room (same as `POST /rooms/:id/leave`). */
export const RoomLeaveEvent = z.strictObject({ roomId: Uuid });
export type RoomLeaveEvent = z.output<typeof RoomLeaveEvent>;

/** Ack data of `room:join`: the room now, and which members have a live connection. */
export const RoomJoinAck = z.object({
  room: RoomStateView,
  connected: z.array(z.string().min(1)),
});
export type RoomJoinAck = z.output<typeof RoomJoinAck>;

/** Ack data of `room:ready` and `room:leave`: the room sequence number after the change. */
export const RoomChangeAck = z.object({ seq: z.int().min(0) });
export type RoomChangeAck = z.output<typeof RoomChangeAck>;

/** `match:player_presence` payload (lobby and match). */
export const PlayerPresencePayload = z.object({
  playerHandle: z.string().min(1),
  connected: z.boolean(),
});
export type PlayerPresencePayload = z.output<typeof PlayerPresencePayload>;

/** Server events whose payload is defined so far, with their envelopes. */
export const RoomStateEnvelope = socketEnvelope(RoomStateView);
export type RoomStateEnvelope = z.output<typeof RoomStateEnvelope>;
export const PlayerPresenceEnvelope = socketEnvelope(PlayerPresencePayload);
export type PlayerPresenceEnvelope = z.output<typeof PlayerPresenceEnvelope>;

export const MatchCountdownEnvelope = socketEnvelope(MatchCountdownPayload);
export type MatchCountdownEnvelope = z.output<typeof MatchCountdownEnvelope>;
export const MatchStartedEnvelope = socketEnvelope(MatchStartedPayload);
export type MatchStartedEnvelope = z.output<typeof MatchStartedEnvelope>;
export const MatchGuessResultEnvelope = socketEnvelope(MatchGuessResultPayload);
export type MatchGuessResultEnvelope = z.output<typeof MatchGuessResultEnvelope>;
export const MatchProgressEnvelope = socketEnvelope(MatchProgressPayload);
export type MatchProgressEnvelope = z.output<typeof MatchProgressEnvelope>;
export const MatchEndedEnvelope = socketEnvelope(MatchEndedPayload);
export type MatchEndedEnvelope = z.output<typeof MatchEndedEnvelope>;
