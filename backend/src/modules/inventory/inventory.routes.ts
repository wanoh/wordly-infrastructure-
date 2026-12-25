import {
  BuyCosmeticResponse,
  EquipRequest,
  GemBalanceView,
  InventoryView,
  ShopCosmeticsResponse,
  Uuid,
} from '@wordplay/schemas';
import { Router } from 'express';
import { authOf, requireAuth } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import { idempotencyKeyOf, idempotent } from '../../http/idempotency.ts';
import { sendJson } from '../../http/respond.ts';
import type { Database } from '../../infra/db.ts';
import type { SessionAuthenticator } from '../identity/session.service.ts';
import type { InventoryService } from './inventory.service.ts';

export interface InventoryRouterOptions {
  db: Database;
  sessions: SessionAuthenticator;
  service: InventoryService;
}

function itemIdOf(params: Readonly<Record<string, unknown>>): string {
  const parsed = Uuid.safeParse(params['itemId']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 'That item is not on sale');
  return parsed.data;
}

/** Backend PRD §5.5: balance, shop (cosmetics), inventory. Mounted under `/v1`. Never cached. */
export function inventoryRouter(options: InventoryRouterOptions): Router {
  const { db, service } = options;
  const router = Router();
  const auth = requireAuth(options.sessions);
  router.use(['/economy', '/shop', '/inventory'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/economy/balance', auth, async (req, res) => {
    sendJson(res, GemBalanceView, await service.balance(authOf(req).playerId));
  });

  router.get('/shop/cosmetics', auth, async (req, res) => {
    sendJson(res, ShopCosmeticsResponse, { items: await service.shop(authOf(req).playerId) });
  });

  router.post('/shop/cosmetics/:itemId/buy', auth, async (req, res) => {
    const key = idempotencyKeyOf(req);
    const itemId = itemIdOf(req.params);
    const playerId = authOf(req).playerId;
    const collections = await service.collectionsOf(playerId);
    const outcome = await idempotent(
      db,
      {
        scope: 'shop.cosmetics.buy',
        playerId,
        key,
        request: { itemId },
        schema: BuyCosmeticResponse,
      },
      async (tx) => ({
        status: 201,
        body: await service.buy(tx, playerId, itemId, key, collections),
      }),
    );
    sendJson(res, BuyCosmeticResponse, outcome.body, outcome.status);
  });

  router.get('/inventory', auth, async (req, res) => {
    sendJson(res, InventoryView, await service.inventory(authOf(req).playerId));
  });

  router.put('/inventory/equipped', auth, async (req, res) => {
    const input = EquipRequest.parse(req.body);
    sendJson(
      res,
      InventoryView,
      await service.equip(authOf(req).playerId, input.slot, input.itemId),
    );
  });

  return router;
}
