import { z } from 'zod';
import { ErrorCode } from './errors.js';
import { IsoDateTime, Uuid } from './primitives.js';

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
