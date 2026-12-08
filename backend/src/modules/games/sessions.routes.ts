import {
  ActiveGameSessionsResponse,
  CreateGameSessionRequest,
  GameSessionView,
  GuessRequest,
  GuessResponse,
  RecentResultsQuery,
  RecentResultsResponse,
  StatsQuery,
  StatsView,
  Uuid,
} from '@wordplay/schemas';
import { Router, type Request } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { idempotencyKeyOf, idempotent } from '../../http/idempotency.ts';
import { rateLimit, type RateLimiter } from '../../http/rate-limit.ts';
import { sendJson } from '../../http/respond.ts';
import type { Database } from '../../infra/db.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { GameSessionService } from './game-session.service.ts';

export interface SessionsRouterOptions {
  db: Database;
  sessions: SessionAuthenticator;
  service: GameSessionService;
  limiter: RateLimiter;
  limits: { guessesPerMinute: number };
}

/** Results returned when the client asks for no particular number. */
const RECENT_RESULTS_DEFAULT = 5;

const byPlayer = (req: Request) => req.auth?.playerId;

function sessionIdOf(params: Readonly<Record<string, unknown>>): string {
  const parsed = Uuid.safeParse(params['id']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 'Session not found');
  return parsed.data;
}

/** Backend PRD §5.3 sessions, guesses and stats. Mounted under `/v1`. Never cached. */
export function sessionsRouter(options: SessionsRouterOptions): Router {
  const { db, service, limiter } = options;
  const router = Router();
  const auth = requireAuth(options.sessions);
  router.use(['/sessions', '/stats'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.post('/sessions', auth, async (req, res) => {
    const key = idempotencyKeyOf(req);
    const input = CreateGameSessionRequest.parse(req.body);
    const playerId = authOf(req).playerId;
    const outcome = await idempotent(
      db,
      { scope: 'sessions.create', playerId, key, request: input, schema: GameSessionView },
      (tx) => service.create(tx, playerId, input),
    );
    sendJson(res, GameSessionView, outcome.body, outcome.status);
  });

  // Registered before `/sessions/:id` so "active" and "recent" are not taken for ids.
  router.get('/sessions/active', auth, async (req, res) => {
    sendJson(res, ActiveGameSessionsResponse, {
      sessions: await service.active(authOf(req).playerId),
    });
  });

  router.get('/sessions/recent', auth, async (req, res) => {
    const { limit } = RecentResultsQuery.parse(req.query);
    sendJson(res, RecentResultsResponse, {
      sessions: await service.recent(
        authOf(req).playerId,
        limit === undefined ? RECENT_RESULTS_DEFAULT : Number(limit),
      ),
    });
  });

  router.get('/sessions/:id', auth, async (req, res) => {
    sendJson(
      res,
      GameSessionView,
      await service.get(authOf(req).playerId, sessionIdOf(req.params)),
    );
  });

  router.post(
    '/sessions/:id/guesses',
    auth,
    rateLimit(limiter, [
      {
        bucket: 'guess',
        limit: options.limits.guessesPerMinute,
        windowSeconds: 60,
        key: byPlayer,
      },
    ]),
    async (req, res) => {
      const sessionId = sessionIdOf(req.params);
      const input = GuessRequest.parse(req.body);
      sendJson(res, GuessResponse, await service.guess(authOf(req).playerId, sessionId, input));
    },
  );

  router.get('/stats/me', auth, async (req, res) => {
    const { gameId } = StatsQuery.parse(req.query);
    sendJson(res, StatsView, await service.stats(authOf(req).playerId, gameId));
  });

  return router;
}
