import {
  Features,
  type MySubscriptionView,
  type PlanVersionView,
  type QueuedPeriodView,
  type SubscriptionPreview,
} from '@wordplay/schemas';
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { purchaseOrders } from '../../db/schema/index.ts';
import {
  planFeatures,
  planVersions,
  subscriptionEvents,
  subscriptionPeriods,
  subscriptionPlans,
  subscriptions,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import {
  chain,
  classify,
  DAY_MS,
  planPeriod,
  type Classified,
  type PassPurchase,
  type PassRow,
  type PeriodPlan,
} from './period-plan.ts';

type Db = Database | Transaction;
type OrderRow = typeof purchaseOrders.$inferSelect;

export interface SubscriptionServiceOptions {
  db: Database;
  /** Grace after the last pass ends, entitlements kept (General PRD §12: 3 days). */
  graceDays: number;
  /** Periods that may wait to start (Backend PRD §11: stack ≤ 3). */
  maxQueuedPeriods: number;
  now?: () => Date;
}

/** `applyPaidPeriod` answer: applied, or money that needs a person (never lost). */
export type ApplyOutcome =
  | { applied: true; effect: PeriodPlan['effect']; subscriptionId: string }
  | { applied: false; reason: 'queue_full' | 'plan_version_missing' };

const OPEN_STATUSES = ['pending', 'active', 'grace'] as const;

/** A version is on sale while its window covers now and it has a price and a length. */
const currentVersion = (now: Date) =>
  and(
    lte(planVersions.activeFrom, now),
    or(isNull(planVersions.activeTo), gt(planVersions.activeTo, now)),
  );

/**
 * Prepaid passes (Backend PRD §4.6, §5.7, §11; General PRD §12). Owns subscription rows,
 * periods and events; entitlements read them (and only `EntitlementsService` answers
 * entitlement questions).
 */
export class SubscriptionService {
  readonly #db: Database;
  readonly #o: SubscriptionServiceOptions;
  readonly #now: () => Date;

  constructor(options: SubscriptionServiceOptions) {
    this.#db = options.db;
    this.#o = options;
    this.#now = options.now ?? (() => new Date());
  }

  /** Current version of every plan, by rank, with its features. */
  async plans(): Promise<PlanVersionView[]> {
    const now = this.#now();
    const rows = await this.#db
      .select({
        id: planVersions.id,
        planId: planVersions.planId,
        version: planVersions.version,
        priceMinor: planVersions.priceMinor,
        periodDays: planVersions.periodDays,
        activeFrom: planVersions.activeFrom,
        name: subscriptionPlans.name,
        rank: subscriptionPlans.rank,
      })
      .from(planVersions)
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, planVersions.planId))
      .where(currentVersion(now))
      .orderBy(asc(subscriptionPlans.rank), desc(planVersions.activeFrom));
    // The newest current version of each plan.
    const current = rows.filter((r, i) => rows.findIndex((x) => x.planId === r.planId) === i);
    if (current.length === 0) return [];
    const features = await this.#db
      .select()
      .from(planFeatures)
      .where(
        inArray(
          planFeatures.planVersionId,
          current.map((r) => r.id),
        ),
      );
    return current.map((r) => {
      const purchasable = r.planId !== 'explorer' && r.priceMinor !== null && r.periodDays !== null;
      return {
        planVersionId: r.id,
        planId: r.planId,
        name: r.name,
        rank: r.rank,
        version: r.version,
        priceMinor: r.priceMinor === null ? null : Number(r.priceMinor),
        currency: r.priceMinor === null ? null : 'USD',
        periodDays: r.periodDays,
        purchasable,
        features: Features.parse(
          Object.fromEntries(
            features.filter((f) => f.planVersionId === r.id).map((f) => [f.featureKey, f.value]),
          ),
        ),
      };
    });
  }

  /**
   * The version a checkout may sell: current, not Explorer, priced (D-04: no price yet →
   * not for sale).
   */
  async purchasableVersion(db: Db, planVersionId: string): Promise<PassPurchase> {
    const now = this.#now();
    const [v] = await db
      .select({
        id: planVersions.id,
        planId: planVersions.planId,
        priceMinor: planVersions.priceMinor,
        periodDays: planVersions.periodDays,
        rank: subscriptionPlans.rank,
      })
      .from(planVersions)
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, planVersions.planId))
      .where(and(eq(planVersions.id, planVersionId), currentVersion(now)));
    if (
      v === undefined ||
      v.planId === 'explorer' ||
      v.priceMinor === null ||
      v.periodDays === null
    ) {
      throw new AppError('NOT_FOUND', 'That pass is not on sale');
    }
    return {
      planId: v.planId,
      rank: v.rank,
      planVersionId: v.id,
      priceMinor: v.priceMinor,
      periodDays: v.periodDays,
    };
  }

  /** What buying `purchase` would do now (shown at checkout; recomputed on payment). */
  async preview(db: Db, playerId: string, purchase: PassPurchase): Promise<SubscriptionPreview> {
    const now = this.#now();
    const rows = await this.#rows(db, playerId);
    const plan = planPeriod({
      state: classify(rows, now),
      purchase,
      now,
      futurePeriods: await this.#futurePeriods(db, rows, now),
      maxQueued: this.#o.maxQueuedPeriods,
    });
    if ('refused' in plan) {
      throw new AppError('CONFLICT', 'You already have the most passes waiting to start', {
        details: { reason: 'queue_full', maxQueued: plan.maxQueued },
      });
    }
    return {
      effect: plan.effect,
      planId: purchase.planId,
      startsAt: plan.startsAt.toISOString(),
      endsAt: plan.endsAt.toISOString(),
      convertedDays: plan.effect === 'upgrade' ? plan.convertedDays : 0,
    };
  }

  /**
   * Backend PRD §11 `applyPaidPeriod(order)`, inside the verifier's fulfilment transaction.
   * Serialised per player; a replay of the same order changes nothing (one period per order
   * and source).
   */
  async applyPaidPeriod(tx: Transaction, order: OrderRow): Promise<ApplyOutcome> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`subscriptions:${order.playerId}`}))`,
    );
    const [already] = await tx
      .select({ subscriptionId: subscriptionPeriods.subscriptionId })
      .from(subscriptionPeriods)
      .where(
        and(eq(subscriptionPeriods.orderId, order.id), eq(subscriptionPeriods.source, 'purchase')),
      );
    if (already) {
      return { applied: true, effect: 'stack', subscriptionId: already.subscriptionId };
    }

    const [v] = await tx
      .select({
        id: planVersions.id,
        planId: planVersions.planId,
        priceMinor: planVersions.priceMinor,
        periodDays: planVersions.periodDays,
        rank: subscriptionPlans.rank,
      })
      .from(planVersions)
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, planVersions.planId))
      .where(eq(planVersions.id, order.productRef));
    // The order snapshotted a priced version; it may have been retired since: still honoured.
    if (v === undefined || v.periodDays === null || v.priceMinor === null) {
      return { applied: false, reason: 'plan_version_missing' };
    }
    const purchase: PassPurchase = {
      planId: v.planId,
      rank: v.rank,
      planVersionId: v.id,
      priceMinor: v.priceMinor,
      periodDays: v.periodDays,
    };

    const now = this.#now();
    const rows = await this.#rows(tx, order.playerId);
    const state = await this.#settle(tx, classify(rows, now), now);
    const plan = planPeriod({
      state,
      purchase,
      now,
      futurePeriods: await this.#futurePeriods(
        tx,
        [state.live, ...state.queued].filter(isRow),
        now,
      ),
      maxQueued: this.#o.maxQueuedPeriods,
    });
    if ('refused' in plan) return { applied: false, reason: 'queue_full' };

    const subscriptionId = await this.#write(tx, order, purchase, state, plan, now);
    return { applied: true, effect: plan.effect, subscriptionId };
  }

  /** `GET /v1/subscriptions/me`. */
  async me(playerId: string): Promise<MySubscriptionView> {
    const now = this.#now();
    const rows = await this.#rows(this.#db, playerId);
    const { live, queued } = classify(rows, now);
    const open = [live, ...queued].filter(isRow);
    const planOf = new Map(open.map((r) => [r.id, r.planId]));
    const periods =
      open.length === 0
        ? []
        : await this.#db
            .select()
            .from(subscriptionPeriods)
            .where(
              and(
                inArray(
                  subscriptionPeriods.subscriptionId,
                  open.map((r) => r.id),
                ),
                gt(subscriptionPeriods.startsAt, now),
              ),
            )
            .orderBy(asc(subscriptionPeriods.startsAt));
    const queuedPeriods: QueuedPeriodView[] = periods.map((p) => ({
      planId: planOf.get(p.subscriptionId) ?? 'explorer',
      startsAt: p.startsAt.toISOString(),
      endsAt: p.endsAt.toISOString(),
      days: p.days,
      source: p.source,
    }));
    const [reminders] = live
      ? await this.#db
          .select({ on: subscriptions.remindersEnabled })
          .from(subscriptions)
          .where(eq(subscriptions.id, live.id))
      : [];
    const status =
      live === null
        ? null
        : live.periodEnd.getTime() <= now.getTime()
          ? 'grace'
          : live.status === 'pending'
            ? 'active'
            : live.status;
    return {
      plan: live?.planId ?? 'explorer',
      status,
      periodEnd: live?.periodEnd.toISOString() ?? null,
      graceUntil: live?.graceUntil?.toISOString() ?? null,
      queuedPeriods,
      remindersEnabled: reminders?.on ?? true,
    };
  }

  async #rows(db: Db, playerId: string): Promise<PassRow[]> {
    const rows = await db
      .select({
        id: subscriptions.id,
        planId: planVersions.planId,
        rank: subscriptionPlans.rank,
        planVersionId: subscriptions.planVersionId,
        priceMinor: planVersions.priceMinor,
        periodDays: planVersions.periodDays,
        status: subscriptions.status,
        periodStart: subscriptions.periodStart,
        periodEnd: subscriptions.periodEnd,
        graceUntil: subscriptions.graceUntil,
      })
      .from(subscriptions)
      .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId))
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, planVersions.planId))
      .where(
        and(
          eq(subscriptions.playerId, playerId),
          inArray(subscriptions.status, [...OPEN_STATUSES]),
        ),
      );
    return rows;
  }

  async #futurePeriods(db: Db, rows: readonly PassRow[], now: Date): Promise<Map<string, number>> {
    if (rows.length === 0) return new Map();
    const counts = await db
      .select({ id: subscriptionPeriods.subscriptionId, n: sql<number>`count(*)::int` })
      .from(subscriptionPeriods)
      .where(
        and(
          inArray(
            subscriptionPeriods.subscriptionId,
            rows.map((r) => r.id),
          ),
          gt(subscriptionPeriods.startsAt, now),
        ),
      )
      .groupBy(subscriptionPeriods.subscriptionId);
    return new Map(counts.map((c) => [c.id, c.n]));
  }

  /**
   * Brings statuses in line with time before changing anything (the hourly lifecycle job
   * does the same, M6-2): finished rows expire, the live row is `active` or `grace`.
   */
  async #settle(tx: Transaction, state: Classified, now: Date): Promise<Classified> {
    for (const r of state.ended) {
      await tx
        .update(subscriptions)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(subscriptions.id, r.id));
      await this.#event(tx, r.id, 'expired', {}, now);
    }
    const live = state.live;
    if (live) {
      const status = live.periodEnd.getTime() <= now.getTime() ? 'grace' : 'active';
      if (live.status !== status) {
        await tx
          .update(subscriptions)
          .set({ status, updatedAt: now })
          .where(eq(subscriptions.id, live.id));
        if (live.status === 'pending') await this.#event(tx, live.id, 'activated', {}, now);
      }
      return { ...state, live: { ...live, status }, ended: [] };
    }
    return { ...state, ended: [] };
  }

  async #write(
    tx: Transaction,
    order: OrderRow,
    purchase: PassPurchase,
    state: Classified,
    plan: PeriodPlan,
    now: Date,
  ): Promise<string> {
    const g = this.#o.graceDays;
    const period = (
      subscriptionId: string,
      startsAt: Date,
      endsAt: Date,
      days: number,
      source: 'purchase' | 'upgrade_conversion',
    ) =>
      tx.insert(subscriptionPeriods).values({
        subscriptionId,
        orderId: order.id,
        startsAt,
        endsAt,
        days,
        source,
        createdAt: now,
      });
    const insertRow = async (status: 'active' | 'pending', start: Date, end: Date) => {
      const [row] = await tx
        .insert(subscriptions)
        .values({
          playerId: order.playerId,
          planVersionId: purchase.planVersionId,
          status,
          periodStart: start,
          periodEnd: end,
          graceUntil: new Date(end.getTime() + g * DAY_MS),
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: subscriptions.id });
      if (row === undefined) throw new Error('subscription insert returned nothing');
      return row.id;
    };
    const data = { orderId: order.id, planVersionId: purchase.planVersionId };

    let head: { id: string; periodStart: Date; periodEnd: Date };
    let target: string;
    switch (plan.effect) {
      case 'new': {
        if (state.live) await this.#close(tx, state.live, now, 'replaced', data);
        target = await insertRow('active', plan.startsAt, plan.endsAt);
        await period(target, plan.startsAt, plan.endsAt, purchase.periodDays, 'purchase');
        await this.#event(tx, target, 'created', { ...data, effect: 'new' }, now);
        head = { id: target, periodStart: plan.startsAt, periodEnd: plan.endsAt };
        break;
      }
      case 'stack': {
        target = plan.row.id;
        await tx
          .update(subscriptions)
          .set({
            status: 'active',
            periodEnd: plan.endsAt,
            // Kept ≥ period_end here; the re-chain below sets the final grace.
            graceUntil: new Date(plan.endsAt.getTime() + g * DAY_MS),
            updatedAt: now,
          })
          .where(eq(subscriptions.id, target));
        await period(target, plan.startsAt, plan.endsAt, purchase.periodDays, 'purchase');
        await this.#event(tx, target, 'period_added', { ...data, effect: 'stack' }, now);
        head = { id: target, periodStart: plan.row.periodStart, periodEnd: plan.endsAt };
        break;
      }
      case 'upgrade': {
        await this.#close(tx, plan.from, now, 'upgraded', {
          ...data,
          convertedDays: plan.convertedDays,
        });
        target = await insertRow('active', plan.startsAt, plan.endsAt);
        if (plan.convertedDays > 0) {
          await period(
            target,
            plan.startsAt,
            plan.paidStartsAt,
            plan.convertedDays,
            'upgrade_conversion',
          );
        }
        await period(target, plan.paidStartsAt, plan.endsAt, purchase.periodDays, 'purchase');
        await this.#event(
          tx,
          target,
          'created',
          {
            ...data,
            effect: 'upgrade',
            fromSubscriptionId: plan.from.id,
            convertedDays: plan.convertedDays,
          },
          now,
        );
        head = { id: target, periodStart: plan.startsAt, periodEnd: plan.endsAt };
        break;
      }
      case 'downgrade': {
        if (plan.extend) {
          target = plan.extend.id;
          await tx
            .update(subscriptions)
            .set({
              periodEnd: plan.endsAt,
              graceUntil: new Date(plan.endsAt.getTime() + g * DAY_MS),
              updatedAt: now,
            })
            .where(eq(subscriptions.id, target));
          await this.#event(tx, target, 'period_added', { ...data, effect: 'downgrade' }, now);
        } else {
          target = await insertRow('pending', plan.startsAt, plan.endsAt);
          await this.#event(tx, target, 'created', { ...data, effect: 'downgrade' }, now);
        }
        await period(target, plan.startsAt, plan.endsAt, purchase.periodDays, 'purchase');
        const live = state.live;
        if (live === null) throw new Error('downgrade without a live pass');
        head = { id: live.id, periodStart: live.periodStart, periodEnd: live.periodEnd };
        break;
      }
    }

    // Re-lay the queue behind the head and give grace to the last row only.
    const queued = await tx
      .select({
        id: subscriptions.id,
        periodStart: subscriptions.periodStart,
        periodEnd: subscriptions.periodEnd,
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.playerId, order.playerId),
          eq(subscriptions.status, 'pending'),
          gt(subscriptions.periodStart, now),
        ),
      )
      .orderBy(asc(subscriptions.periodStart));
    const slots = [head, ...queued.filter((q) => q.id !== head.id)];
    for (const u of chain(slots, g)) {
      await tx
        .update(subscriptions)
        .set({
          periodStart: u.periodStart,
          periodEnd: u.periodEnd,
          graceUntil: u.graceUntil,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, u.id));
      if (u.shiftMs !== 0) {
        const shift = sql`make_interval(secs => ${u.shiftMs / 1000})`;
        await tx
          .update(subscriptionPeriods)
          .set({
            startsAt: sql`${subscriptionPeriods.startsAt} + ${shift}`,
            endsAt: sql`${subscriptionPeriods.endsAt} + ${shift}`,
          })
          .where(eq(subscriptionPeriods.subscriptionId, u.id));
        await this.#event(tx, u.id, 'rescheduled', { shiftMs: u.shiftMs, orderId: order.id }, now);
      }
    }
    return target;
  }

  /** Ends a pass now (upgrade, or replaced after its grace by another plan). */
  async #close(
    tx: Transaction,
    row: PassRow,
    now: Date,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const end = row.periodEnd.getTime() > now.getTime() ? now : row.periodEnd;
    await tx
      .update(subscriptions)
      .set({ status: 'expired', periodEnd: end, graceUntil: now, updatedAt: now })
      .where(eq(subscriptions.id, row.id));
    await this.#event(tx, row.id, type, data, now);
  }

  async #event(
    tx: Transaction,
    subscriptionId: string,
    type: string,
    data: Record<string, unknown>,
    now: Date,
  ): Promise<void> {
    await tx.insert(subscriptionEvents).values({ subscriptionId, type, data, createdAt: now });
  }
}

const isRow = (r: PassRow | null): r is PassRow => r !== null;
