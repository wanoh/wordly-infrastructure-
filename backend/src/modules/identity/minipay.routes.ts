import {
  AuthSessionResponse,
  MiniPaySessionRequest,
  ProofChallengeRequest,
  ProofChallengeResponse,
  ProofCompleteRequest,
  ProofCompleteResponse,
  ProofStatusResponse,
  Uuid,
} from '@wordplay/schemas';
import { Router } from 'express';
import {
  readDeviceCookie,
  setDeviceCookie,
  setSessionCookies,
  type CookieSettings,
} from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { byBodyAddress, byIp, rateLimit, type RateLimiter } from '../../http/rate-limit.ts';
import { sendJson } from '../../http/respond.ts';
import { PROOF_CHALLENGE_ENDPOINT, type MiniPayAuthService } from './minipay-auth.service.ts';

export interface MiniPayRouterOptions {
  service: MiniPayAuthService;
  limiter: RateLimiter;
  cookies: CookieSettings;
  deviceCookieMaxAgeDays: number;
  limits: { perIp: number; perAddress: number };
}

/** MiniPay auth endpoints (Backend PRD §5.1). Mounted under `/v1`. */
export function miniPayRouter(options: MiniPayRouterOptions): Router {
  const { service, limiter, cookies } = options;
  const router = Router();
  const limited = (name: string, withAddress: boolean) =>
    rateLimit(limiter, [
      { bucket: `${name}:ip`, limit: options.limits.perIp, windowSeconds: 60, key: byIp },
      ...(withAddress
        ? [
            {
              bucket: `${name}:address`,
              limit: options.limits.perAddress,
              windowSeconds: 60,
              key: byBodyAddress,
            },
          ]
        : []),
    ]);

  router.post('/auth/minipay/session', limited('minipay-session', true), async (req, res) => {
    const body = MiniPaySessionRequest.parse(req.body);
    const result = await service.session({
      address: body.address,
      chainId: body.chainId,
      deviceCredential: readDeviceCookie(req),
    });
    if (result.kind === 'proof_required') {
      throw new AppError('PROOF_REQUIRED', 'Confirm it is you to continue on this device', {
        details: { challengeEndpoint: PROOF_CHALLENGE_ENDPOINT },
      });
    }
    const { issued } = result;
    if (result.newDeviceCredential !== undefined) {
      setDeviceCookie(res, cookies, result.newDeviceCredential, options.deviceCookieMaxAgeDays);
    }
    setSessionCookies(res, cookies, {
      token: issued.token,
      csrfToken: issued.csrfToken,
      expiresAt: issued.session.expiresAt,
    });
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, AuthSessionResponse, {
      player: result.player,
      session: {
        channel: issued.session.channel,
        expiresAt: issued.session.expiresAt.toISOString(),
        csrfToken: issued.csrfToken,
      },
      isNewPlayer: result.isNewPlayer,
    });
  });

  router.post(
    '/auth/minipay/proof/challenge',
    limited('minipay-challenge', true),
    async (req, res) => {
      const body = ProofChallengeRequest.parse(req.body);
      const { deviceCredential, response } = await service.createChallenge(body);
      setDeviceCookie(res, cookies, deviceCredential, options.deviceCookieMaxAgeDays);
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, ProofChallengeResponse, response);
    },
  );

  router.post(
    '/auth/minipay/proof/complete',
    limited('minipay-complete', false),
    async (req, res) => {
      const body = ProofCompleteRequest.parse(req.body);
      await service.completeProof({ ...body, deviceCredential: readDeviceCookie(req) });
      sendJson(res, ProofCompleteResponse, { status: 'confirming' }, 202);
    },
  );

  router.get('/auth/minipay/proof/:challengeId', async (req, res) => {
    const parsed = Uuid.safeParse(req.params.challengeId);
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Challenge not found');
    const status = await service.challengeStatus(parsed.data, readDeviceCookie(req));
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, ProofStatusResponse, status);
  });

  return router;
}
