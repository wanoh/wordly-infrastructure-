import { Features, type PlanId } from '@wordplay/schemas';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../infra/db.ts';
import { planFeatures, planVersions, subscriptionPlans } from '../schema/index.ts';

export interface PlanSeed {
  id: PlanId;
  name: string;
  rank: number;
  version: {
    version: string;
    /** Null until D-04 sets prices (BLOCKING M6). */
    priceMinor: bigint | null;
    currency: string | null;
    periodDays: number | null;
    activeFrom: Date;
    features: Features;
  };
}

const V1_FROM = new Date('2026-01-01T00:00:00Z');

/** General PRD §12 capability table with D-15 Explorer defaults. */
export const PLAN_SEEDS: readonly PlanSeed[] = [
  {
    id: 'explorer',
    name: 'Explorer',
    rank: 0,
    version: {
      version: 'v1',
      priceMinor: null,
      currency: null,
      periodDays: null,
      activeFrom: V1_FROM,
      features: {
        'practice.daily_limit': 10,
        'rooms.create_daily_limit': 3,
        'stats.level': 'basic',
        'formats.allowed': 'core',
        'history.days': 30,
        'cosmetics.collections': ['standard'],
        'rooms.customization': 'basic',
      },
    },
  },
  {
    id: 'plus',
    name: 'Plus',
    rank: 1,
    version: {
      version: 'v1',
      priceMinor: null,
      currency: null,
      periodDays: 30,
      activeFrom: V1_FROM,
      features: {
        'practice.daily_limit': null,
        'rooms.create_daily_limit': null,
        'stats.level': 'advanced',
        'formats.allowed': 'expanded',
        'history.days': 365,
        'cosmetics.collections': ['standard', 'plus'],
        'rooms.customization': 'expanded',
      },
    },
  },
  {
    id: 'champion',
    name: 'Champion',
    rank: 2,
    version: {
      version: 'v1',
      priceMinor: null,
      currency: null,
      periodDays: 30,
      activeFrom: V1_FROM,
      features: {
        'practice.daily_limit': null,
        'rooms.create_daily_limit': null,
        'stats.level': 'expanded',
        'formats.allowed': 'all',
        'history.days': 365,
        'cosmetics.collections': ['standard', 'plus', 'premium'],
        'rooms.customization': 'advanced',
      },
    },
  },
];

const canonical = (value: unknown) => JSON.stringify(value);

/**
 * `seed:plans`: idempotent. Plan names/ranks are upserted; a plan version is immutable once
 * created (passes keep their version's features), so a seed that disagrees with an existing
 * version fails and asks for a new version instead of rewriting it.
 */
export async function seedPlans(
  db: Database,
  seeds: readonly PlanSeed[] = PLAN_SEEDS,
): Promise<{ plans: number; versionsCreated: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('seed:plans'))`);
    let versionsCreated = 0;
    for (const seed of seeds) {
      const features = Features.parse(seed.version.features);
      await tx
        .insert(subscriptionPlans)
        .values({ id: seed.id, name: seed.name, rank: seed.rank })
        .onConflictDoUpdate({
          target: subscriptionPlans.id,
          set: { name: seed.name, rank: seed.rank },
        });
      const v = seed.version;
      const [created] = await tx
        .insert(planVersions)
        .values({
          planId: seed.id,
          version: v.version,
          priceMinor: v.priceMinor,
          currency: v.currency,
          periodDays: v.periodDays,
          activeFrom: v.activeFrom,
        })
        .onConflictDoNothing()
        .returning({ id: planVersions.id });
      if (created) {
        versionsCreated++;
        await tx.insert(planFeatures).values(
          Object.entries(features).map(([featureKey, value]) => ({
            planVersionId: created.id,
            featureKey,
            // Drizzle maps a JS null to SQL NULL; "unlimited" is the JSON value null.
            value: value ?? sql`'null'::jsonb`,
          })),
        );
        continue;
      }
      const stored = await tx
        .select({ key: planFeatures.featureKey, value: planFeatures.value })
        .from(planFeatures)
        .innerJoin(planVersions, eq(planVersions.id, planFeatures.planVersionId))
        .where(
          sql`${planVersions.planId} = ${seed.id} and ${planVersions.version} = ${seed.version.version}`,
        );
      const storedFeatures = Object.fromEntries(stored.map((r) => [r.key, r.value]));
      const sortKeys = (o: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
      if (canonical(sortKeys(storedFeatures)) !== canonical(sortKeys(features))) {
        throw new Error(
          `Plan ${seed.id} ${seed.version.version} already exists with different features; versions are immutable, add a new version`,
        );
      }
    }
    return { plans: seeds.length, versionsCreated };
  });
}
