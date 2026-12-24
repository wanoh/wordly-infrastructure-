import { RoomStateEnvelope } from '@wordplay/schemas';
import type { Logger } from 'pino';
import type { Namespace } from 'socket.io';
import type { RoomChange, RoomService } from '../matches/room.service.ts';
import type { Presence } from './presence.ts';

export const roomChannel = (roomId: string) => `room:${roomId}`;
export const playerChannel = (playerId: string) => `player:${playerId}`;

export interface RoomBroadcasterOptions {
  /** `/play` namespace of a Socket.IO server with the Redis adapter (any process). */
  nsp: Namespace;
  rooms: Pick<RoomService, 'state'>;
  presence: Pick<Presence, 'clear'>;
  logger: Logger;
  /** Check envelopes against the shared schema before sending (non-production). */
  validate: boolean;
}

/**
 * Turns committed room changes into `room:state` events for every member on every node,
 * then removes the sockets of players who left (and of everyone when the room ended), so a
 * former member hears nothing more from the room. State is read fresh after the commit;
 * clients keep the highest `seq`, so out-of-order delivery is harmless.
 */
export class RoomBroadcaster {
  readonly #o: RoomBroadcasterOptions;

  constructor(options: RoomBroadcasterOptions) {
    this.#o = options;
  }

  /** Fire and forget: failures are logged, never thrown at the request that caused them. */
  readonly onChange = (change: RoomChange): void => {
    this.broadcast(change).catch((err: unknown) => {
      this.#o.logger.warn({ err, roomId: change.roomId }, 'room broadcast failed');
    });
  };

  async broadcast(change: RoomChange): Promise<void> {
    const { nsp, rooms, presence, validate } = this.#o;
    const state = await rooms.state(change.roomId);
    if (state === null) return;
    const envelope = {
      type: 'room:state' as const,
      roomId: state.id,
      seq: state.seq,
      serverTime: new Date().toISOString(),
      payload: state,
    };
    const channel = roomChannel(change.roomId);
    nsp.to(channel).emit('room:state', validate ? RoomStateEnvelope.parse(envelope) : envelope);
    for (const playerId of change.left) {
      nsp.in(playerChannel(playerId)).socketsLeave(channel);
      await presence.clear(change.roomId, playerId);
    }
    if (change.ended) nsp.in(channel).socketsLeave(channel);
  }
}
