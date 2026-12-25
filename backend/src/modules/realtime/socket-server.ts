import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import {
  MatchGuessEvent,
  MatchGuessResultPayload,
  MatchResyncEvent,
  MatchStartAck,
  MatchStartEvent,
  MatchView,
  PlayerPresenceEnvelope,
  RoomChangeAck,
  RoomJoinAck,
  RoomJoinEvent,
  RoomLeaveEvent,
  RoomReadyEvent,
  SESSION_COOKIE,
  SOCKET_NAMESPACE,
  type ErrorCode,
  type SessionChannel,
} from '@wordplay/schemas';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { Server, type Namespace, type Socket } from 'socket.io';
import type { z } from 'zod';
import { players } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import type { Database } from '../../infra/db.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { MatchService } from '../matches/match.service.ts';
import type { RoomService } from '../matches/room.service.ts';
import type { Presence, PresenceEntry } from './presence.ts';
import { playerChannel, roomChannel } from './room-broadcaster.ts';

const PLAYER_CHANNELS: readonly SessionChannel[] = ['minipay', 'web'];
/** Largest client message accepted (bytes). Every client event is tiny. */
const MAX_MESSAGE_BYTES = 16 * 1024;

export interface RealtimeLimits {
  /** Client events per socket-rate window, per player (all sockets together). */
  eventsPerWindow: number;
  windowSeconds: number;
  /** Re-check the session at most this often (logout or expiry ends the socket). */
  reauthSeconds: number;
  /** Presence counts for this long after the last heartbeat. */
  presenceTtlSeconds: number;
  /** `match:guess` per player (Backend PRD §8: 5 per 2 s), on top of the event limit. */
  guessesPerWindow: number;
  guessWindowSeconds: number;
}

export interface RealtimeOptions {
  db: Database;
  logger: Logger;
  sessions: SessionAuthenticator;
  rooms: Pick<RoomService, 'isCurrentMember' | 'state' | 'seqOf' | 'setReady' | 'leave'>;
  matches: Pick<MatchService, 'start' | 'guess' | 'view' | 'playerDisconnected'>;
  presence: Presence;
  limiter: RateLimiter;
  allowedOrigins: readonly string[];
  limits: RealtimeLimits;
  /** Check outgoing envelopes and acks against the shared schemas (non-production). */
  validate: boolean;
}

interface SocketData {
  playerId: string;
  handle: string;
  /** Raw session token, kept in memory only to re-check the session; never logged. */
  token: string;
  checkedAt: number;
}

type Ack = (response: unknown) => void;
type PlaySocket = Socket<Record<string, never>, Record<string, never>, never, SocketData>;

/** Reads one cookie from a `Cookie` header (same decoding as cookie-parser). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw.replace(/^"(.*)"$/u, '$1')) || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const failure = (code: ErrorCode) => ({ ok: false as const, error: { code } });

/** Socket.IO error with `data.code`, shown to the client as `connect_error`. */
function connectError(code: ErrorCode): Error {
  return Object.assign(new Error(code), { data: { code } });
}

/** The `room:…` channel this socket has joined, if any (one room per socket). */
function joinedRoom(socket: PlaySocket): string | undefined {
  for (const name of socket.rooms) if (name.startsWith('room:')) return name.slice(5);
  return undefined;
}

export interface Realtime {
  io: Server;
  nsp: Namespace;
  close(): Promise<void>;
}

/**
 * Socket.IO server on namespace `/play` (Backend PRD §8). Handshake: the `wp_session`
 * cookie verified exactly like REST, from an allowed Origin. WebSocket transport only, so
 * nodes behind a load balancer need no sticky sessions; the Redis adapter carries
 * broadcasts between nodes.
 */
export function attachRealtime(
  httpServer: HttpServer,
  redisUrl: string,
  o: RealtimeOptions,
): Realtime {
  const originAllowed = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    return origin !== undefined && o.allowedOrigins.includes(origin);
  };
  const io = new Server(httpServer, {
    transports: ['websocket'],
    serveClient: false,
    maxHttpBufferSize: MAX_MESSAGE_BYTES,
    // Cross-site WebSocket hijacking guard: browsers always send Origin on upgrade.
    allowRequest: (req, callback) => {
      callback(null, originAllowed(req));
    },
  });
  const pub = new Redis(redisUrl, { lazyConnect: false });
  const sub = pub.duplicate();
  for (const client of [pub, sub]) {
    client.on('error', (err: unknown) => {
      o.logger.warn({ err }, 'socket adapter redis error');
    });
  }
  io.adapter(createAdapter(pub, sub));
  // Only `/play` exists.
  io.of('/').use((_socket, next) => {
    next(connectError('NOT_FOUND'));
  });
  const nsp = io.of(SOCKET_NAMESPACE);
  /** Set by close(): sockets dropped by a shutdown reconnect elsewhere; no presence or grace. */
  let closing = false;

  nsp.use((socket: PlaySocket, next) => {
    void (async () => {
      const token = readCookie(socket.handshake.headers.cookie, SESSION_COOKIE);
      const session = token === undefined ? null : await o.sessions.authenticate(token);
      if (token === undefined || session === null || !PLAYER_CHANNELS.includes(session.channel)) {
        next(connectError('UNAUTHENTICATED'));
        return;
      }
      const [player] = await o.db
        .select({ handle: players.publicHandle, status: players.status })
        .from(players)
        .where(eq(players.id, session.playerId))
        .limit(1);
      if (player?.status !== 'active') {
        next(connectError('UNAUTHENTICATED'));
        return;
      }
      socket.data = {
        playerId: session.playerId,
        handle: player.handle,
        token,
        checkedAt: Date.now(),
      };
      next();
    })().catch((err: unknown) => {
      o.logger.error({ err }, 'socket handshake failed');
      next(connectError('INTERNAL_ERROR'));
    });
  });

  const validated = <S extends z.ZodType>(schema: S, value: z.input<S>) =>
    o.validate ? schema.parse(value) : value;

  async function emitPresence(
    roomId: string,
    handle: string,
    connected: boolean,
    except?: PlaySocket,
  ) {
    const envelope = validated(PlayerPresenceEnvelope, {
      type: 'match:player_presence',
      roomId,
      // Presence is not a room change: it carries the current seq and does not advance it.
      seq: await o.rooms.seqOf(roomId),
      serverTime: new Date().toISOString(),
      payload: { playerHandle: handle, connected },
    });
    (except ? except.to(roomChannel(roomId)) : nsp.to(roomChannel(roomId))).emit(
      'match:player_presence',
      envelope,
    );
  }

  nsp.on('connection', (socket: PlaySocket) => {
    const { playerId, handle } = socket.data;
    const entry = (): PresenceEntry => ({ playerId, handle, socketId: socket.id });
    void socket.join(playerChannel(playerId));

    async function sessionStillValid(): Promise<boolean> {
      if (Date.now() - socket.data.checkedAt < o.limits.reauthSeconds * 1000) return true;
      const session = await o.sessions.authenticate(socket.data.token);
      if (session?.playerId !== playerId) return false;
      socket.data.checkedAt = Date.now();
      return true;
    }

    /** The player's last socket left the room: tell the room, start any match grace. */
    async function gone(roomId: string): Promise<void> {
      if (closing) return;
      await emitPresence(roomId, handle, false);
      await o.matches.playerDisconnected(roomId, playerId);
    }

    async function leaveSocketRoom(roomId: string): Promise<void> {
      await socket.leave(roomChannel(roomId));
      const { last } = await o.presence.disconnect(roomId, entry());
      if (last) await gone(roomId);
    }

    /** Validates, rate-limits and acks one client event. */
    function onEvent<S extends z.ZodType, R>(
      event: string,
      schema: S,
      ackSchema: z.ZodType<R>,
      run: (input: z.output<S>) => Promise<R>,
    ) {
      socket.on(
        event as never,
        (async (...args: unknown[]) => {
          const last = args.at(-1);
          const ack: Ack = typeof last === 'function' ? (last as Ack) : () => undefined;
          const payload = typeof args[0] === 'function' ? undefined : args[0];
          try {
            if (!(await sessionStillValid())) {
              ack(failure('UNAUTHENTICATED'));
              socket.disconnect(true);
              return;
            }
            const { allowed } = await o.limiter.hit(
              'socket-events',
              playerId,
              o.limits.eventsPerWindow,
              o.limits.windowSeconds,
            );
            if (!allowed) {
              ack(failure('RATE_LIMITED'));
              return;
            }
            const input = schema.safeParse(payload);
            if (!input.success) {
              ack(failure('VALIDATION_FAILED'));
              return;
            }
            const data = await run(input.data);
            ack({ ok: true, data: validated(ackSchema, data) });
          } catch (err) {
            if (err instanceof AppError) {
              ack(failure(err.code));
              return;
            }
            o.logger.error({ err, event }, 'socket event failed');
            ack(failure('INTERNAL_ERROR'));
          }
        }) as never,
      );
    }

    onEvent('room:join', RoomJoinEvent, RoomJoinAck, async ({ roomId }) => {
      if (!(await o.rooms.isCurrentMember(playerId, roomId))) {
        throw new AppError('NOT_FOUND', 'Room not found');
      }
      const previous = joinedRoom(socket);
      if (previous !== undefined && previous !== roomId) await leaveSocketRoom(previous);
      if (previous !== roomId) {
        await socket.join(roomChannel(roomId));
        const { first } = await o.presence.connect(roomId, entry());
        if (first) await emitPresence(roomId, handle, true, socket);
      }
      const room = await o.rooms.state(roomId);
      if (room === null) throw new AppError('NOT_FOUND', 'Room not found');
      return { room, connected: await o.presence.connectedHandles(roomId) };
    });

    onEvent('room:ready', RoomReadyEvent, RoomChangeAck, async ({ ready }) => {
      const roomId = joinedRoom(socket);
      if (roomId === undefined) throw new AppError('NOT_FOUND', 'Join a room first');
      return o.rooms.setReady(playerId, roomId, ready);
    });

    onEvent('room:leave', RoomLeaveEvent, RoomChangeAck, async ({ roomId }) => {
      const result = await o.rooms.leave(playerId, roomId);
      // The broadcaster removes all of this player's sockets on every node; this one at once.
      if (joinedRoom(socket) === roomId) await leaveSocketRoom(roomId);
      return result;
    });

    onEvent('match:start', MatchStartEvent, MatchStartAck, async ({ roomId }) => {
      if (joinedRoom(socket) !== roomId) throw new AppError('NOT_FOUND', 'Join the room first');
      return o.matches.start(playerId, roomId);
    });

    onEvent('match:guess', MatchGuessEvent, MatchGuessResultPayload, async (input) => {
      const { allowed } = await o.limiter.hit(
        'match-guess',
        playerId,
        o.limits.guessesPerWindow,
        o.limits.guessWindowSeconds,
      );
      if (!allowed) throw new AppError('RATE_LIMITED', 'Slow down');
      return o.matches.guess(playerId, input);
    });

    // `lastSeq` is accepted for the PRD shape; the answer is always the full snapshot.
    onEvent('match:resync', MatchResyncEvent, MatchView, async ({ matchId }) =>
      o.matches.view(playerId, matchId),
    );

    const heartbeat = setInterval(
      () => {
        const roomId = joinedRoom(socket);
        if (roomId === undefined) return;
        o.presence.refresh(roomId, entry()).catch((err: unknown) => {
          o.logger.warn({ err }, 'presence refresh failed');
        });
      },
      Math.max(1000, (o.limits.presenceTtlSeconds * 1000) / 3),
    );
    heartbeat.unref();

    socket.on('disconnecting', () => {
      clearInterval(heartbeat);
      const roomId = joinedRoom(socket);
      if (roomId === undefined) return;
      void o.presence
        .disconnect(roomId, entry())
        .then(({ last }) => (last ? gone(roomId) : undefined))
        .catch((err: unknown) => {
          o.logger.warn({ err }, 'presence disconnect failed');
        });
    });
  });

  return {
    io,
    nsp,
    close: async () => {
      closing = true;
      await io.close();
      await Promise.allSettled([pub.quit(), sub.quit()]);
    },
  };
}

/**
 * A Socket.IO server with no HTTP listener, for processes that only send (the worker):
 * its broadcasts reach every API node's clients through the Redis adapter.
 */
export function createEmitterOnly(redisUrl: string, logger: Logger): Realtime {
  const io = new Server();
  const pub = new Redis(redisUrl);
  const sub = pub.duplicate();
  for (const client of [pub, sub]) {
    client.on('error', (err: unknown) => {
      logger.warn({ err }, 'socket emitter redis error');
    });
  }
  io.adapter(createAdapter(pub, sub));
  return {
    io,
    nsp: io.of(SOCKET_NAMESPACE),
    close: async () => {
      await io.close();
      await Promise.allSettled([pub.quit(), sub.quit()]);
    },
  };
}
