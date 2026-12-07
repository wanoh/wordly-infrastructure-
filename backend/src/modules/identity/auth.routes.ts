import { SessionView } from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, clearSessionCookies, requireAuth, type CookieSettings } from '../../http/auth.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from './session.service.ts';

/** Session endpoints shared by every auth strategy (Backend PRD §5.1). Mounted under `/v1`. */
export function authRouter(sessions: SessionAuthenticator, cookies: CookieSettings): Router {
  const router = Router();

  // Lets a client that cannot read the API's `wp_csrf` cookie (other site) recover its
  // CSRF token after a reload.
  router.get('/auth/session', requireAuth(sessions), (req, res) => {
    const auth = authOf(req);
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, SessionView, {
      channel: auth.channel,
      expiresAt: auth.expiresAt.toISOString(),
      csrfToken: sessions.csrfTokenFor(auth.sessionId),
    });
  });

  router.post('/auth/logout', requireAuth(sessions), async (req, res) => {
    await sessions.revoke(authOf(req).sessionId);
    clearSessionCookies(res, cookies);
    res.status(204).end();
  });

  return router;
}
