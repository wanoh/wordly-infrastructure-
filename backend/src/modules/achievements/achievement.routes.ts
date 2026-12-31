import {
  AchievementsResponse,
  MyAchievementsResponse,
  OnchainPublishView,
  SetOnchainConsentRequest,
} from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { AchievementService } from './achievement.service.ts';

export interface AchievementRouterOptions {
  sessions: SessionAuthenticator;
  service: Pick<AchievementService, 'list' | 'mine' | 'setConsent'>;
}

/** Backend PRD §5.8. Mounted under `/v1`. */
export function achievementRouter(options: AchievementRouterOptions): Router {
  const { service } = options;
  const router = Router();
  const auth = requireAuth(options.sessions);

  // The catalogue is public and the same for everyone.
  router.get('/achievements', async (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    sendJson(res, AchievementsResponse, { achievements: await service.list() });
  });

  router.use('/me', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/me/achievements', auth, async (req, res) => {
    sendJson(res, MyAchievementsResponse, await service.mine(authOf(req).playerId));
  });

  // Idempotent by nature (sets a state), so no Idempotency-Key.
  router.put('/me/consents/onchain', auth, async (req, res) => {
    const input = SetOnchainConsentRequest.parse(req.body);
    sendJson(
      res,
      OnchainPublishView,
      await service.setConsent(authOf(req).playerId, input.granted),
    );
  });

  return router;
}
