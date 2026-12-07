import type { Features } from '@wordplay/schemas';
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/http/errors.ts';
import type { Database } from '../src/infra/db.ts';
import {
  consumeLimit,
  requireFeature,
} from '../src/modules/subscriptions/entitlements.middleware.ts';
import type { Entitlements } from '../src/modules/subscriptions/entitlements.service.ts';

const features = {
  'practice.daily_limit': 10,
  'rooms.create_daily_limit': 3,
  'stats.level': 'basic',
  'formats.allowed': 'core',
  'history.days': 30,
  'cosmetics.collections': ['standard'],
  'rooms.customization': 'basic',
} satisfies Features;

const consumed: string[] = [];
const fake: Entitlements = {
  get: () => Promise.resolve({ plan: 'explorer', features }),
  feature: (_playerId, key) => Promise.resolve(features[key]),
  consumeLimit: (_db, playerId, key) => {
    consumed.push(`${playerId}:${key}`);
    return Promise.resolve({ used: 1, limit: 3 });
  },
  usage: () => {
    throw new Error('not used by the middleware');
  },
};

const req = { auth: { playerId: 'p1' } } as unknown as Request;
const res = {} as unknown as Response;

async function run(handler: (req: Request, res: Response, next: NextFunction) => unknown) {
  let nextCalled = false;
  await handler(req, res, () => {
    nextCalled = true;
  });
  return nextCalled;
}

describe('requireFeature', () => {
  it('passes when the plan allows it', async () => {
    const mw = requireFeature(fake, 'history.days', (days) => days >= 30);
    expect(await run(mw)).toBe(true);
  });

  it('refuses with 403 ENTITLEMENT_REQUIRED naming the feature', async () => {
    const mw = requireFeature(fake, 'stats.level', (level) => level !== 'basic');
    const err: unknown = await run(mw).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({
      code: 'ENTITLEMENT_REQUIRED',
      status: 403,
      details: { feature: 'stats.level' },
    });
  });
});

describe('consumeLimit middleware', () => {
  it('uses one unit for the signed-in player, then continues', async () => {
    const mw = consumeLimit(fake, {} as unknown as Database, 'rooms.create_daily_limit');
    expect(await run(mw)).toBe(true);
    expect(consumed).toEqual(['p1:rooms.create_daily_limit']);
  });
});
