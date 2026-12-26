import {
  EntitlementsView,
  LIMIT_FEATURE_KEYS,
  type FeatureKey,
  type Features,
  type LimitFeatureKey,
  type LimitUsageView,
  type PlanId,
} from '@wordplay/schemas';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  planFeatures,
  planVersions,
  subscriptionPeriods,
  subscriptions,
  usageCounters,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { nextResetAt, puzzleDateFor } from '../games/daily-time.ts';
import { cacheSeconds, mergeFeatures } from './features.ts';

export interface LimitUsage {
  used: number;
  /** `null` = unlimited. */
  limit: number | null;
}

/** What other modules may ask (Backend PRD §2: only this service answers entitlements). */
export interface Entitlements {
  get(playerId: string): Promise<EntitlementsView>;
  feature<K extends FeatureKey>(playerId: string, key: K): Promise<Features[K]>;
  /**
   * Uses one unit of a daily allowance (period = puzzle date in DAILY_TZ) atomically.
   * Pass the caller's transaction so the unit is returned if the caller's work fails.
   */
  consumeLimit(
    db: Database | Transaction,
    playerId: string,
    key: LimitFeatureKey,
  ): Promise<LimitUsage>;
  /** Today's use of every daily allowance (read fresh, not cached). */
  usage(playerId: string): Promise<Record<LimitFeatureKey, LimitUsageView>>;
}

export interface EntitlementsServiceOptions {
  db: Database;
  redis: Redis;
  dailyTimeZone: string;
  cacheTtlSeconds?: number;
  now?: () => Date;
  onCacheError?: (err: unknown) => void;
}

const cacheKey = (playerId: string) => `wordplay:entitlements:v1:${playerId}`;

/**
 * `entitlements(playerId)` (Backend PRD §11): Explorer's current version merged with the
 * player's live (active or grace) pass version, cached in Redis for 60 s. Redis failures
 * fall back to the database.
 */
export class EntitlementsService implements Entitlements {
  readonly #db: Database;
  readonly #redis: Redis;
  readonly #tz: string;
  readonly #ttl: number;
  readonly #now: () => Date;
  readonly #onCacheError: (err: unknown) => void;

  constructor(options: EntitlementsServiceOptions) {
    this.#db = options.db;
    this.#redis = options.redis;
    this.#tz = options.dailyTimeZone;
    this.#ttl = options.cacheTtlSeconds ?? 60;
    this.#now = options.now ?? (() => new Date());
    this.#onCacheError = options.onCacheError ?? (() => undefined);
  }

  async get(playerId: string): Promise<EntitlementsView> {
    try {
      const cached = await this.#redis.get(cacheKey(playerId));
      if (cached !== null) {
        const parsed = EntitlementsView.safeParse(JSON.parse(cached));
        if (parsed.success) return parsed.data;
      }
    } catch (err) {
      this.#onCacheError(err);
    }
    const { view, changesAt } = await this.#compute(playerId);
    try {
      await this.#redis.set(
        cacheKey(playerId),
        JSON.stringify(view),
        'EX',
        cacheSeconds(this.#ttl, this.#now(), changesAt),
      );
    } catch (err) {
      this.#onCacheError(err);
    }
    return view;
  }

  async feature<K extends FeatureKey>(playerId: string, key: K): Promise<Features[K]> {
    return (await this.get(playerId)).features[key];
  }

  /** Call after any subscription change (M6). */
  async invalidate(playerId: string): Promise<void> {
    try {
      await this.#redis.del(cacheKey(playerId));
    } catch (err) {
      this.#onCacheError(err);
    }
  }

  async consumeLimit(
    db: Database | Transaction,
    playerId: string,
    key: LimitFeatureKey,
  ): Promise<LimitUsage> {
    const limit = await this.feature(playerId, key);
    const now = this.#now();
    const refuse = () =>
      new AppError('LIMIT_REACHED', 'Daily limit reached', {
        details: { feature: key, limit, resetsAt: nextResetAt(now, this.#tz).toISOString() },
      });
    if (limit !== null && limit <= 0) throw refuse();
    // INSERT … ON CONFLICT DO UPDATE SET count = count + 1 WHERE count < limit (PRD §11).
    const [row] = await db
      .insert(usageCounters)
      .values({ playerId, featureKey: key, periodKey: puzzleDateFor(now, this.#tz), count: 1 })
      .onConflictDoUpdate({
        target: [usageCounters.playerId, usageCounters.featureKey, usageCounters.periodKey],
        set: { count: sql`${usageCounters.count} + 1` },
        ...(limit !== null && { setWhere: sql`${usageCounters.count} < ${limit}` }),
      })
      .returning({ count: usageCounters.count });
    if (row === undefined) throw refuse();
    return { used: row.count, limit };
  }

  async usage(playerId: string): Promise<Record<LimitFeatureKey, LimitUsageView>> {
    const { features } = await this.get(playerId);
    const now = this.#now();
    const rows = await this.#db
      .select({ key: usageCounters.featureKey, count: usageCounters.count })
      .from(usageCounters)
      .where(
        and(
          eq(usageCounters.playerId, playerId),
          eq(usageCounters.periodKey, puzzleDateFor(now, this.#tz)),
          inArray(usageCounters.featureKey, [...LIMIT_FEATURE_KEYS]),
        ),
      );
    const resetsAt = nextResetAt(now, this.#tz).toISOString();
    const usageOf = (key: LimitFeatureKey): LimitUsageView => ({
      used: rows.find((r) => r.key === key)?.count ?? 0,
      limit: features[key],
      resetsAt,
    });
    return {
      'practice.daily_limit': usageOf('practice.daily_limit'),
      'rooms.create_daily_limit': usageOf('rooms.create_daily_limit'),
    };
  }

  async #compute(playerId: string): Promise<{ view: EntitlementsView; changesAt: Date | null }> {
    const now = this.#now();
    const [explorer] = await this.#db
      .select({ id: planVersions.id, activeTo: planVersions.activeTo })
      .from(planVersions)
      .where(
        and(
          eq(planVersions.planId, 'explorer'),
          lte(planVersions.activeFrom, now),
          or(isNull(planVersions.activeTo), gt(planVersions.activeTo, now)),
        ),
      )
      .orderBy(desc(planVersions.activeFrom))
      .limit(1);
    if (explorer === undefined) {
      // Ops failure: `seed:plans` has not run (or every Explorer version is retired).
      throw new AppError('MAINTENANCE', 'Plans are not configured');
    }
    const liveUntil = sql<Date>`coalesce(${subscriptions.graceUntil}, ${subscriptions.periodEnd})`;
    const [live] = await this.#db
      .select({
        planId: planVersions.planId,
        planVersionId: subscriptions.planVersionId,
        until: subscriptions.periodEnd,
        graceUntil: subscriptions.graceUntil,
      })
      .from(subscriptions)
      .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
      .where(
        and(
          eq(subscriptions.playerId, playerId),
          // `pending` counts only as a queued, paid pass (it has a period) whose start has
          // come before the lifecycle job ran; an unpaid pending row never grants.
          or(
            inArray(subscriptions.status, ['active', 'grace']),
            and(
              eq(subscriptions.status, 'pending'),
              sql`exists (select 1 from ${subscriptionPeriods} where ${subscriptionPeriods.subscriptionId} = ${subscriptions.id})`,
            ),
          ),
          lte(subscriptions.periodStart, now),
          gt(liveUntil, now),
        ),
      )
      .orderBy(desc(subscriptions.periodStart))
      .limit(1);

    const versionIds = live ? [explorer.id, live.planVersionId] : [explorer.id];
    const rows = await this.#db
      .select()
      .from(planFeatures)
      .where(inArray(planFeatures.planVersionId, versionIds));
    const features = mergeFeatures(
      rows.filter((r) => r.planVersionId === explorer.id),
      live ? rows.filter((r) => r.planVersionId === live.planVersionId) : [],
    );
    const activeUntil = live ? (live.graceUntil ?? live.until) : null;
    const changes = [activeUntil, explorer.activeTo].filter((d): d is Date => d !== null);
    const changesAt =
      changes.length === 0 ? null : new Date(Math.min(...changes.map((d) => d.getTime())));
    const plan: PlanId = live?.planId ?? 'explorer';
    return {
      view: {
        plan,
        ...(activeUntil !== null && { activeUntil: activeUntil.toISOString() }),
        features,
      },
      changesAt,
    };
  }
}
