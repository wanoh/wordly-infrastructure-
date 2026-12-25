import {
  CreatePurchaseRequest,
  GemProductsResponse,
  PaymentOptionsQuery,
  PaymentOptionsResponse,
  PurchaseOrderView,
  SubmitPurchaseRequest,
  Uuid,
} from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { idempotencyKeyOf, idempotent } from '../../http/idempotency.ts';
import { rateLimit, type RateLimiter } from '../../http/rate-limit.ts';
import { sendJson } from '../../http/respond.ts';
import type { Database } from '../../infra/db.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { PurchaseService } from './purchase.service.ts';

export interface PurchaseRouterOptions {
  db: Database;
  sessions: SessionAuthenticator;
  service: PurchaseService;
  limiter: RateLimiter;
  limits: { purchasesPerMinute: number };
}

function orderIdOf(params: Readonly<Record<string, unknown>>): string {
  const parsed = Uuid.safeParse(params['orderId']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 'Order not found');
  return parsed.data;
}

/** Backend PRD §5.6: payment options, gem packs and orders. Mounted under `/v1`. */
export function purchaseRouter(options: PurchaseRouterOptions): Router {
  const { db, service } = options;
  const router = Router();
  const auth = requireAuth(options.sessions);
  router.use(['/payments', '/purchases', '/shop/gem-products'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  const limit = rateLimit(options.limiter, [
    {
      bucket: 'purchases-player',
      limit: options.limits.purchasesPerMinute,
      windowSeconds: 60,
      key: (req) => authOf(req).playerId,
    },
  ]);

  router.get('/payments/options', auth, async (req, res) => {
    const query = PaymentOptionsQuery.parse(req.query);
    sendJson(res, PaymentOptionsResponse, await service.options(query.channel));
  });

  router.get('/shop/gem-products', auth, async (_req, res) => {
    sendJson(res, GemProductsResponse, { products: await service.gemProducts() });
  });

  router.post('/purchases', auth, limit, async (req, res) => {
    const key = idempotencyKeyOf(req);
    const input = CreatePurchaseRequest.parse(req.body);
    const session = authOf(req);
    const prepared = await service.prepareCreate(session.channel);
    const outcome = await idempotent(
      db,
      {
        scope: 'purchases.create',
        playerId: session.playerId,
        key,
        request: input,
        schema: PurchaseOrderView,
      },
      async (tx) => ({
        status: 201,
        body: await service.create(tx, session.playerId, input, key, prepared),
      }),
    );
    sendJson(res, PurchaseOrderView, outcome.body, outcome.status);
  });

  router.post('/purchases/:orderId/submit', auth, limit, async (req, res) => {
    const orderId = orderIdOf(req.params);
    const input = SubmitPurchaseRequest.parse(req.body);
    sendJson(
      res,
      PurchaseOrderView,
      await service.submit(authOf(req).playerId, orderId, input.txHash),
    );
  });

  router.get('/purchases/:orderId', auth, async (req, res) => {
    sendJson(
      res,
      PurchaseOrderView,
      await service.get(authOf(req).playerId, orderIdOf(req.params)),
    );
  });

  return router;
}
