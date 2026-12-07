import { EntitlementsView } from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { Entitlements } from './entitlements.service.ts';

/** `GET /v1/me/entitlements`: clients render plan gates from this, never from constants. */
export function entitlementsRouter(options: {
  sessions: SessionAuthenticator;
  entitlements: Entitlements;
}): Router {
  const router = Router();
  router.get('/me/entitlements', requireAuth(options.sessions), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, EntitlementsView, await options.entitlements.get(authOf(req).playerId));
  });
  return router;
}
