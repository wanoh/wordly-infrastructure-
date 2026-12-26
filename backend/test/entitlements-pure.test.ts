import { Features, FEATURE_KEYS } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { latestSeedVersion, PLAN_SEEDS } from '../src/db/seeds/plans.ts';
import { DB_FEATURE_KEYS } from '../src/db/schema/index.ts';
import { cacheSeconds, mergeFeatures } from '../src/modules/subscriptions/features.ts';

const rows = (features: Record<string, unknown>) =>
  Object.entries(features).map(([featureKey, value]) => ({ featureKey, value }));
const seed = (id: string) => {
  const plan = PLAN_SEEDS.find((p) => p.id === id);
  if (plan === undefined) throw new Error(id);
  return latestSeedVersion(plan).features;
};

describe('plan seeds (General PRD §12, D-15)', () => {
  it('every plan defines every feature with a valid value', () => {
    for (const plan of PLAN_SEEDS) {
      for (const v of plan.versions) expect(Features.parse(v.features)).toBeTruthy();
    }
    expect(PLAN_SEEDS.map((p) => p.id)).toEqual(['explorer', 'plus', 'champion']);
  });

  it('D-04: the passes are on sale at $1.99 (Plus) and $3.99 (Champion) for 30 days', () => {
    const sale = (id: string) => {
      const plan = PLAN_SEEDS.find((p) => p.id === id);
      if (plan === undefined) throw new Error(id);
      const v = latestSeedVersion(plan);
      return { price: v.priceMinor, currency: v.currency, days: v.periodDays };
    };
    expect(sale('plus')).toEqual({ price: 199n, currency: 'USD', days: 30 });
    expect(sale('champion')).toEqual({ price: 399n, currency: 'USD', days: 30 });
    expect(sale('explorer').price).toBeNull();
    // A priced version keeps the features of the one it follows (prices only changed).
    for (const plan of PLAN_SEEDS) {
      const [first] = plan.versions;
      expect(latestSeedVersion(plan).features).toEqual(first?.features);
    }
  });

  it('Explorer defaults match D-15', () => {
    expect(seed('explorer')).toMatchObject({
      'practice.daily_limit': 10,
      'rooms.create_daily_limit': 3,
      'history.days': 30,
      'stats.level': 'basic',
    });
  });

  it('paid plans are unlimited for practice and room creation', () => {
    for (const id of ['plus', 'champion']) {
      expect(seed(id)['practice.daily_limit']).toBeNull();
      expect(seed(id)['rooms.create_daily_limit']).toBeNull();
    }
  });

  it('DB feature-key CHECK list mirrors the shared schema', () => {
    expect([...DB_FEATURE_KEYS]).toEqual([...FEATURE_KEYS]);
  });
});

describe('mergeFeatures', () => {
  it('Explorer alone', () => {
    expect(mergeFeatures(rows(seed('explorer')))).toEqual(seed('explorer'));
  });

  it('a pass overrides key by key, including null = unlimited', () => {
    const merged = mergeFeatures(rows(seed('explorer')), [
      { featureKey: 'practice.daily_limit', value: null },
      { featureKey: 'stats.level', value: 'advanced' },
    ]);
    expect(merged['practice.daily_limit']).toBeNull();
    expect(merged['stats.level']).toBe('advanced');
    expect(merged['history.days']).toBe(30);
  });

  it('missing keys, unknown keys and bad values are configuration errors', () => {
    const partial = rows(seed('explorer')).filter((r) => r.featureKey !== 'history.days');
    expect(() => mergeFeatures(partial)).toThrow();
    expect(() =>
      mergeFeatures([...rows(seed('explorer')), { featureKey: 'nope', value: 1 }]),
    ).toThrow();
    expect(() =>
      mergeFeatures(rows(seed('explorer')), [{ featureKey: 'practice.daily_limit', value: -1 }]),
    ).toThrow();
  });
});

describe('cacheSeconds', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  it('uses the TTL when nothing changes soon', () => {
    expect(cacheSeconds(60, now, null)).toBe(60);
    expect(cacheSeconds(60, now, new Date('2026-12-08T00:00:00Z'))).toBe(60);
  });
  it('never caches past a pass ending, and at least one second', () => {
    expect(cacheSeconds(60, now, new Date('2026-12-07T12:00:10Z'))).toBe(10);
    expect(cacheSeconds(60, now, new Date('2026-12-07T11:00:00Z'))).toBe(1);
  });
});
