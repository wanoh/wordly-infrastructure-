import type { FeatureKey, Features, LimitFeatureKey } from '@wordplay/schemas';
import type { RequestHandler } from 'express';
import { authOf } from '../../http/auth.ts';
import { AppError } from '../../http/errors.ts';
import type { Database } from '../../infra/db.ts';
import type { Entitlements } from './entitlements.service.ts';

/**
 * `requireFeature(key)` (Backend PRD §11): mount after `requireAuth`. Refuses with
 * `403 ENTITLEMENT_REQUIRED {feature}` unless `allows(value)` holds for the player's plan.
 */
export function requireFeature<K extends FeatureKey>(
  entitlements: Entitlements,
  key: K,
  allows: (value: Features[K]) => boolean,
): RequestHandler {
  return async (req, _res, next) => {
    const value = await entitlements.feature(authOf(req).playerId, key);
    if (!allows(value)) {
      throw new AppError('ENTITLEMENT_REQUIRED', 'Your plan does not include this', {
        details: { feature: key },
      });
    }
    next();
  };
}

/**
 * `consumeLimit(key)` (Backend PRD §11): mount after `requireAuth`. Uses one unit before the
 * handler runs, so a failing handler still spends it. Where the unit must be returned on
 * failure, call `Entitlements.consumeLimit` inside the handler's transaction instead (as
 * practice sessions do).
 */
export function consumeLimit(
  entitlements: Entitlements,
  db: Database,
  key: LimitFeatureKey,
): RequestHandler {
  return async (req, _res, next) => {
    await entitlements.consumeLimit(db, authOf(req).playerId, key);
    next();
  };
}
