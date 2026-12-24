import {
  CreateRoomRequest,
  CurrentRoomResponse,
  JoinRoomRequest,
  RoomView,
  Uuid,
} from '@wordplay/schemas';
import { Router, type Request } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { idempotencyKeyOf, idempotent } from '../../http/idempotency.ts';
import type { Lockout } from '../../http/lockout.ts';
import { byIp, rateLimit, type RateLimiter } from '../../http/rate-limit.ts';
import { sendJson } from '../../http/respond.ts';
import type { Database } from '../../infra/db.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { RoomChange, RoomService } from './room.service.ts';

export interface RoomsRouterOptions {
  db: Database;
  sessions: SessionAuthenticator;
  service: RoomService;
  limiter: RateLimiter;
  /** Join failures (wrong code or invite) per player and per IP. */
  lockout: Lockout;
  limits: { joinsPerMinute: number };
}

const JOIN_LOCKOUT_BUCKET = 'room-join';

function roomIdOf(params: Readonly<Record<string, unknown>>): string {
  const parsed = Uuid.safeParse(params['id']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 'Room not found');
  return parsed.data;
}

/** Player and IP keys for the join limits; the IP is HMAC'd before it reaches Redis. */
function joinKeys(req: Request): string[] {
  const ip = byIp(req);
  return [`player:${authOf(req).playerId}`, ...(ip === undefined ? [] : [`ip:${ip}`])];
}

/** Backend PRD §5.4 rooms (REST part). Mounted under `/v1`. Never cached. */
export function roomsRouter(options: RoomsRouterOptions): Router {
  const { db, service, limiter, lockout } = options;
  const router = Router();
  const auth = requireAuth(options.sessions);
  router.use('/rooms', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.post('/rooms', auth, async (req, res) => {
    const key = idempotencyKeyOf(req);
    const input = CreateRoomRequest.parse(req.body);
    const playerId = authOf(req).playerId;
    const changes: RoomChange[] = [];
    const outcome = await idempotent(
      db,
      { scope: 'rooms.create', playerId, key, request: input, schema: RoomView },
      (tx) => service.create(tx, playerId, input, changes),
    );
    service.publish(changes);
    sendJson(res, RoomView, outcome.body, outcome.status);
  });

  // Registered before `/rooms/:id` so "current" is not taken for an id.
  router.get('/rooms/current', auth, async (req, res) => {
    sendJson(res, CurrentRoomResponse, { room: await service.current(authOf(req).playerId) });
  });

  router.post(
    '/rooms/join',
    auth,
    rateLimit(limiter, [
      {
        bucket: 'room-join-ip',
        limit: options.limits.joinsPerMinute,
        windowSeconds: 60,
        key: byIp,
      },
      {
        bucket: 'room-join-player',
        limit: options.limits.joinsPerMinute,
        windowSeconds: 60,
        key: (req) => req.auth?.playerId,
      },
    ]),
    async (req, res) => {
      const keys = joinKeys(req);
      const lockedFor = await lockout.lockedFor(JOIN_LOCKOUT_BUCKET, keys);
      if (lockedFor > 0) {
        res.setHeader('Retry-After', String(lockedFor));
        throw new AppError('RATE_LIMITED', 'Too many wrong codes, try again later');
      }
      const input = JoinRoomRequest.parse(req.body);
      try {
        sendJson(res, RoomView, await service.join(authOf(req).playerId, input));
      } catch (err) {
        if (err instanceof AppError && err.code === 'NOT_FOUND') {
          await lockout.recordFailure(JOIN_LOCKOUT_BUCKET, keys);
        }
        throw err;
      }
    },
  );

  router.get('/rooms/:id', auth, async (req, res) => {
    sendJson(res, RoomView, await service.get(authOf(req).playerId, roomIdOf(req.params)));
  });

  router.post('/rooms/:id/leave', auth, async (req, res) => {
    await service.leave(authOf(req).playerId, roomIdOf(req.params));
    // The new seq is in the `room:state` event members receive.
    res.status(204).end();
  });

  router.post('/rooms/:id/close', auth, async (req, res) => {
    await service.close(authOf(req).playerId, roomIdOf(req.params));
    res.status(204).end();
  });

  return router;
}
