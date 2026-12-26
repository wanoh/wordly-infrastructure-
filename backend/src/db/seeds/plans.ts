import { Features, type PlanId } from '@wordplay/schemas';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../infra/db.ts';
import { planFeatures, planVersions, subscriptionPlans } from '../schema/index.ts';

export interface PlanVersionSeed {
  version: string;
  /** US cents; null = not for sale (Explorer, and the unpriced v1 passes). */
  priceMinor: bigint | null;
  currency: string | null;
  periodDays: number | null;
  activeFrom: Date;
  features: Features;
}

export interface PlanSeed {
  id: PlanId;
  name: string;
  rank: number;
  /** Oldest first. Immutable once created: a change is a new version. */
  versions: readonly PlanVersionSeed[];
}

const V1_FROM = new Date('2026-01-01T00:00:00Z');
/** D-04 prices (decided 2026-12-26): the first priced versions of the passes. */
const V2_FROM = new Date('2026-12-26T00:00:00Z');

/** The newest version a seed defines (what new passes are sold at). */
export const latestSeedVersion = (seed: PlanSeed): PlanVersionSeed => {
  const v = seed.versions.at(-1);
  if (v === undefined) throw new Error(`plan ${seed.id} has no versions`);
  return v;
};

const PLUS_FEATURES: Features = {
  'practice.daily_limit': null,
  'rooms.create_daily_limit': null,
  'stats.level': 'advanced',
  'formats.allowed': 'expanded',
  'history.days': 365,
  'cosmetics.collections': ['standard', 'plus'],
  'rooms.customization': 'expanded',
};

const CHAMPION_FEATURES: Features = {
  'practice.daily_limit': null,
  'rooms.create_daily_limit': null,
  'stats.level': 'expanded',
  'formats.allowed': 'all',
  'history.days': 365,
  'cosmetics.collections': ['standard', 'plus', 'premium'],
  'rooms.customization': 'advanced',
};

/**
 * General PRD §12 capability table with D-15 Explorer defaults. Passes: v1 (unpriced, the
 * launch features) and v2 (D-04 prices: Plus $1.99, Champion $3.99 for 30 days, same
 * features).
 */
export const PLAN_SEEDS: readonly PlanSeed[] = [
  {
    id: 'explorer',
    name: 'Explorer',
    rank: 0,
    versions: [
      {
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
    ],
  },
  {
    id: 'plus',
    name: 'Plus',
    rank: 1,
    versions: [
      {
        version: 'v1',
        priceMinor: null,
        currency: null,
        periodDays: 30,
        activeFrom: V1_FROM,
        features: PLUS_FEATURES,
      },
      {
        version: 'v2',
        priceMinor: 199n,
        currency: 'USD',
        periodDays: 30,
        activeFrom: V2_FROM,
        features: PLUS_FEATURES,
      },
    ],
  },
  {
    id: 'champion',
    name: 'Champion',
    rank: 2,
    versions: [
      {
        version: 'v1',
        priceMinor: null,
        currency: null,
        periodDays: 30,
        activeFrom: V1_FROM,
        features: CHAMPION_FEATURES,
      },
      {
        version: 'v2',
        priceMinor: 399n,
        currency: 'USD',
        periodDays: 30,
        activeFrom: V2_FROM,
        features: CHAMPION_FEATURES,
      },
    ],
  },
];

const canonical = (value: unknown) => JSON.stringify(value);

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const sortKeys = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/** Creates the version (true), or checks an existing one matches it exactly (false). */
async function insertVersion(tx: Tx, planId: PlanId, v: PlanVersionSeed): Promise<boolean> {
  const features = Features.parse(v.features);
  const [created] = await tx
    .insert(planVersions)
    .values({
      planId,
      version: v.version,
      priceMinor: v.priceMinor,
      currency: v.currency,
      periodDays: v.periodDays,
      activeFrom: v.activeFrom,
    })
    .onConflictDoNothing()
    .returning({ id: planVersions.id });
  if (created) {
    await tx.insert(planFeatures).values(
      Object.entries(features).map(([featureKey, value]) => ({
        planVersionId: created.id,
        featureKey,
        // Drizzle maps a JS null to SQL NULL; "unlimited" is the JSON value null.
        value: value ?? sql`'null'::jsonb`,
      })),
    );
    return true;
  }
  const [stored] = await tx
    .select()
    .from(planVersions)
    .where(and(eq(planVersions.planId, planId), eq(planVersions.version, v.version)));
  if (stored === undefined)
    throw new Error(`plan ${planId} ${v.version}: insert conflicted but no row`);
  const storedFeatures = await tx
    .select({ key: planFeatures.featureKey, value: planFeatures.value })
    .from(planFeatures)
    .where(eq(planFeatures.planVersionId, stored.id));
  const same =
    stored.priceMinor === v.priceMinor &&
    stored.currency === v.currency &&
    stored.periodDays === v.periodDays &&
    canonical(sortKeys(Object.fromEntries(storedFeatures.map((r) => [r.key, r.value])))) ===
      canonical(sortKeys(features));
  if (!same) {
    throw new Error(
      `Plan ${planId} ${v.version} already exists with a different price, period or features; versions are immutable, add a new version`,
    );
  }
  return false;
}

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
      await tx
        .insert(subscriptionPlans)
        .values({ id: seed.id, name: seed.name, rank: seed.rank })
        .onConflictDoUpdate({
          target: subscriptionPlans.id,
          set: { name: seed.name, rank: seed.rank },
        });
      for (const v of seed.versions) {
        if (await insertVersion(tx, seed.id, v)) versionsCreated++;
      }
    }
    return { plans: seeds.length, versionsCreated };
  });
}
