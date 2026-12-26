import {
  MySubscriptionView,
  SubscriptionCheckoutRequest,
  SubscriptionCheckoutResponse,
  SubscriptionPlansResponse,
  SubscriptionRefundRequest,
  SubscriptionRefundView,
} from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { idempotencyKeyOf, idempotent } from '../../http/idempotency.ts';
import { rateLimit, type RateLimiter } from '../../http/rate-limit.ts';
import { AppError } from '../../http/errors.ts';
import { sendJson } from '../../http/respond.ts';
import type { Database } from '../../infra/db.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { PurchaseService } from '../payments/purchase.service.ts';
import type { RefundService } from '../payments/refund.service.ts';
import type { SubscriptionService } from './subscription.service.ts';

export interface SubscriptionRouterOptions {
  db: Database;
  sessions: SessionAuthenticator;
  subscriptions: SubscriptionService;
  purchases: PurchaseService;
  refunds: Pick<RefundService, 'request'>;
  limiter: RateLimiter;
  limits: { purchasesPerMinute: number };
}

/**
 * Backend PRD §5.7: plans, my pass, pass checkout, stop reminders and refund requests.
 * Mounted under `/v1`.
 */
export function subscriptionRouter(options: SubscriptionRouterOptions): Router {
  const { db, subscriptions, purchases } = options;
  const router = Router();
  const auth = requireAuth(options.sessions);
  // Checkout shares the purchases budget: both create orders.
  const limit = rateLimit(options.limiter, [
    {
      bucket: 'purchases-player',
      limit: options.limits.purchasesPerMinute,
      windowSeconds: 60,
      key: (req) => authOf(req).playerId,
    },
  ]);

  /** Public: the plan comparison is shown before sign-in too. */
  router.get('/subscriptions/plans', async (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    sendJson(res, SubscriptionPlansResponse, { plans: await subscriptions.plans() });
  });

  router.get('/subscriptions/me', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, MySubscriptionView, await subscriptions.me(authOf(req).playerId));
  });

  router.post('/subscriptions/checkout', auth, limit, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const key = idempotencyKeyOf(req);
    const input = SubscriptionCheckoutRequest.parse(req.body);
    const session = authOf(req);
    // RPC-touching checks before the idempotency transaction opens (pool starvation).
    const prepared = await purchases.prepareCreate(session.channel);
    const outcome = await idempotent(
      db,
      {
        scope: 'subscriptions.checkout',
        playerId: session.playerId,
        key,
        request: input,
        schema: SubscriptionCheckoutResponse,
      },
      async (tx) => {
        const version = await subscriptions.purchasableVersion(tx, input.planVersionId);
        const preview = await subscriptions.preview(tx, session.playerId, version);
        const order = await purchases.createSubscription(
          tx,
          session.playerId,
          {
            planVersionId: version.planVersionId,
            tokenSymbol: input.tokenSymbol,
            priceMinor: Number(version.priceMinor),
          },
          key,
          prepared,
        );
        return { status: 201, body: { order, preview } };
      },
    );
    sendJson(res, SubscriptionCheckoutResponse, outcome.body, outcome.status);
  });

  router.post('/subscriptions/me/cancel', auth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, MySubscriptionView, await subscriptions.stopReminders(authOf(req).playerId));
  });

  router.post('/subscriptions/me/refund-request', auth, limit, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { reason } = SubscriptionRefundRequest.parse(req.body);
    const playerId = authOf(req).playerId;
    const orderId = await subscriptions.refundableOrder(playerId);
    if (orderId === null) throw new AppError('NOT_FOUND', 'No paid pass to refund');
    // A second request while one is open answers 409 CONFLICT (one refund per order).
    const refund = await options.refunds.request({ orderId, reason }, { playerId });
    sendJson(
      res,
      SubscriptionRefundView,
      { orderId: refund.orderId, status: refund.status, requestedAt: refund.createdAt },
      201,
    );
  });

  return router;
}
