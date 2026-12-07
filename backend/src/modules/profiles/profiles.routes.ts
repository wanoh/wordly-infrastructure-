import {
  ConsentsView,
  CreateReportRequest,
  CreateReportResponse,
  GrantConsentRequest,
  ProfileOptions,
  ProfileView,
  PublicProfileView,
  RecordableConsentKind,
  UpdateProfileRequest,
} from '@wordplay/schemas';
import { Router, type Request } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { rateLimit, type RateLimiter } from '../../http/rate-limit.ts';
import { sendJson } from '../../http/respond.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { ConsentService } from './consent.service.ts';
import type { ProfileService } from './profile.service.ts';
import type { ReportService } from './report.service.ts';

export interface ProfilesRouterOptions {
  sessions: SessionAuthenticator;
  profiles: ProfileService;
  consents: ConsentService;
  reports: ReportService;
  limiter: RateLimiter;
  limits: { profileUpdatesPerMinute: number; reportsPerHour: number };
}

const byPlayer = (req: Request) => req.auth?.playerId;

/** Backend PRD §5.2 profile, consents and reports. Mounted under `/v1`. */
export function profilesRouter(options: ProfilesRouterOptions): Router {
  const { sessions, profiles, consents, reports, limiter } = options;
  const router = Router();
  const auth = requireAuth(sessions);

  // Public and the same for everyone: config, not player data.
  router.get('/profile/options', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    sendJson(res, ProfileOptions, profiles.options());
  });

  router.get('/profile', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, ProfileView, await profiles.getOwn(authOf(req).playerId));
  });

  router.patch(
    '/profile',
    auth,
    rateLimit(limiter, [
      {
        bucket: 'profile-update',
        limit: options.limits.profileUpdatesPerMinute,
        windowSeconds: 60,
        key: byPlayer,
      },
    ]),
    async (req, res) => {
      const patch = UpdateProfileRequest.parse(req.body);
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, ProfileView, await profiles.update(authOf(req).playerId, patch));
    },
  );

  router.get('/players/:handle', async (req, res) => {
    const handle = req.params.handle;
    if (handle.length === 0 || handle.length > 32)
      throw new AppError('NOT_FOUND', 'Player not found');
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, PublicProfileView, await profiles.getPublic(handle));
  });

  router.get('/me/consents', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, ConsentsView, await consents.list(authOf(req).playerId));
  });

  router.post('/me/consents', auth, async (req, res) => {
    const body = GrantConsentRequest.parse(req.body);
    const playerId = authOf(req).playerId;
    await consents.grant(playerId, body.kind, body.version);
    sendJson(res, ConsentsView, await consents.list(playerId));
  });

  router.delete('/me/consents/:kind', auth, async (req, res) => {
    const kind = RecordableConsentKind.safeParse(req.params['kind']);
    if (!kind.success) throw new AppError('NOT_FOUND', 'Unknown consent');
    const playerId = authOf(req).playerId;
    await consents.revoke(playerId, kind.data);
    sendJson(res, ConsentsView, await consents.list(playerId));
  });

  router.post(
    '/reports',
    auth,
    rateLimit(limiter, [
      {
        bucket: 'reports',
        limit: options.limits.reportsPerHour,
        windowSeconds: 3600,
        key: byPlayer,
      },
    ]),
    async (req, res) => {
      const body = CreateReportRequest.parse(req.body);
      await reports.create(authOf(req).playerId, body);
      sendJson(res, CreateReportResponse, { status: 'received' }, 202);
    },
  );

  return router;
}
