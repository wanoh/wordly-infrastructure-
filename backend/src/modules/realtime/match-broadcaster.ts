import {
  MatchCountdownEnvelope,
  MatchEndedEnvelope,
  MatchGuessResultEnvelope,
  MatchProgressEnvelope,
  MatchStartedEnvelope,
} from '@wordplay/schemas';
import type { Logger } from 'pino';
import type { Namespace } from 'socket.io';
import type { z } from 'zod';
import type { MatchOutbound } from '../matches/match.service.ts';
import { playerChannel, roomChannel } from './room-broadcaster.ts';

const ENVELOPES: Record<MatchOutbound['event'], z.ZodType> = {
  'match:countdown': MatchCountdownEnvelope,
  'match:started': MatchStartedEnvelope,
  'match:guess_result': MatchGuessResultEnvelope,
  'match:progress': MatchProgressEnvelope,
  'match:ended': MatchEndedEnvelope,
};

/**
 * Sends committed match events (Backend PRD §8): room-wide events to the room channel and
 * `match:guess_result` to the guesser's own channel (all their sockets, any node). Every
 * envelope carries the match `seq`; clients ignore events with `seq ≤ lastSeq`.
 */
export class MatchBroadcaster {
  readonly #nsp: Namespace;
  readonly #validate: boolean;
  readonly #logger: Logger;

  constructor(options: { nsp: Namespace; validate: boolean; logger: Logger }) {
    this.#nsp = options.nsp;
    this.#validate = options.validate;
    this.#logger = options.logger;
  }

  readonly publish = (events: readonly MatchOutbound[]): void => {
    for (const e of events) {
      try {
        const envelope = {
          type: e.event,
          roomId: e.roomId,
          matchId: e.matchId,
          seq: e.seq,
          serverTime: new Date().toISOString(),
          payload: e.payload,
        };
        const body: unknown = this.#validate ? ENVELOPES[e.event].parse(envelope) : envelope;
        const channel = e.to === 'room' ? roomChannel(e.roomId) : playerChannel(e.playerId);
        this.#nsp.to(channel).emit(e.event, body);
      } catch (err) {
        this.#logger.error({ err, event: e.event }, 'match event not sent');
      }
    }
  };
}
