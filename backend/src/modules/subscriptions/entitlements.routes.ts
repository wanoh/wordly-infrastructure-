import { MyEntitlementsView } from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { Entitlements } from './entitlements.service.ts';

/**
 * `GET /v1/me/entitlements`: clients render plan gates and remaining daily allowances from
 * this, never from constants.
 */
export function entitlementsRouter(options: {
  sessions: SessionAuthenticator;
  entitlements: Entitlements;
}): Router {
  const router = Router();
  router.get('/me/entitlements', requireAuth(options.sessions), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const playerId = authOf(req).playerId;
    const [view, usage] = await Promise.all([
      options.entitlements.get(playerId),
      options.entitlements.usage(playerId),
    ]);
    sendJson(res, MyEntitlementsView, { ...view, usage });
  });
  return router;
}
