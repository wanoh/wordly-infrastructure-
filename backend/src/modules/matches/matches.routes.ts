import { MatchView, Uuid } from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { MatchService } from './match.service.ts';

/** Backend PRD §5.4: `GET /matches/:id` (participants only; answer only when completed). */
export function matchesRouter(options: {
  sessions: SessionAuthenticator;
  service: Pick<MatchService, 'view'>;
}): Router {
  const router = Router();
  const auth = requireAuth(options.sessions);
  router.get('/matches/:id', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = Uuid.safeParse(req.params['id']);
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Match not found');
    sendJson(res, MatchView, await options.service.view(authOf(req).playerId, parsed.data));
  });
  return router;
}
