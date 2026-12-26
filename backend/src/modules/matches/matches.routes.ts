import {
  MATCH_HISTORY_DEFAULT,
  MatchHistoryQuery,
  MatchHistoryResponse,
  MatchView,
  Uuid,
} from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { MatchHistoryService } from './match-history.ts';
import type { MatchService } from './match.service.ts';

/**
 * Backend PRD §5.3 / §5.4: `GET /matches/history` (window per entitlement) and
 * `GET /matches/:id` (participants only; answer only when completed).
 */
export function matchesRouter(options: {
  sessions: SessionAuthenticator;
  service: Pick<MatchService, 'view'>;
  history: Pick<MatchHistoryService, 'history'>;
}): Router {
  const router = Router();
  const auth = requireAuth(options.sessions);
  // Registered before `/matches/:id` so "history" is not taken for an id.
  router.get('/matches/history', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { cursor, limit } = MatchHistoryQuery.parse(req.query);
    sendJson(
      res,
      MatchHistoryResponse,
      await options.history.history(authOf(req).playerId, {
        cursor,
        limit: limit === undefined ? MATCH_HISTORY_DEFAULT : Number(limit),
      }),
    );
  });
  router.get('/matches/:id', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = Uuid.safeParse(req.params['id']);
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Match not found');
    sendJson(res, MatchView, await options.service.view(authOf(req).playerId, parsed.data));
  });
  return router;
}
