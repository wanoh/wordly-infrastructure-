import {
  Features,
  type MySubscriptionView,
  type PlanVersionView,
  type QueuedPeriodView,
  type SubscriptionPreview,
  type SubscriptionRefundView,
} from '@wordplay/schemas';
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  planFeatures,
  purchaseOrders,
  refundRecords,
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
  /** Renewal banner this many days before the last pass ends (General PRD §12: 3). */
  reminderDays?: number;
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

/** What one lifecycle run did (Backend PRD §11 jobs). */
export interface LifecycleResult {
  /** Players whose passes changed state (their entitlement cache must go). */
  players: string[];
  expired: number;
  graced: number;
  activated: number;
  reminded: number;
}

interface SettleCounts {
  expired: number;
  graced: number;
  activated: number;
}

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
    const { state } = await this.#settle(tx, classify(rows, now), now);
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
    // The banner belongs to the end of the chain (the pass that would lapse).
    const last = queued.at(-1) ?? live;
    const [flags] = last
      ? await this.#db
          .select({
            on: subscriptions.remindersEnabled,
            reminderPeriodEnd: subscriptions.reminderPeriodEnd,
          })
          .from(subscriptions)
          .where(eq(subscriptions.id, last.id))
      : [];
    const renewalReminder =
      last !== null &&
      flags?.on === true &&
      flags.reminderPeriodEnd?.getTime() === last.periodEnd.getTime()
        ? {
            planId: last.planId,
            periodEnd: last.periodEnd.toISOString(),
            graceUntil: last.graceUntil?.toISOString() ?? null,
          }
        : null;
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
      remindersEnabled: flags?.on ?? true,
      renewalReminder,
      refundRequest: await this.#latestRefund(playerId),
    };
  }

  /**
   * `POST /v1/subscriptions/me/cancel` (Backend PRD §5.7): "Stop reminders". Passes are
   * prepaid and never auto-renew, so this only turns renewal reminders off on every open
   * pass; they keep running to their end (General PRD §12). Repeating it changes nothing.
   */
  async stopReminders(playerId: string): Promise<MySubscriptionView> {
    await this.#db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`subscriptions:${playerId}`}))`);
      const now = this.#now();
      const stopped = await tx
        .update(subscriptions)
        .set({ remindersEnabled: false, updatedAt: now })
        .where(
          and(
            eq(subscriptions.playerId, playerId),
            inArray(subscriptions.status, [...OPEN_STATUSES]),
            eq(subscriptions.remindersEnabled, true),
          ),
        )
        .returning({ id: subscriptions.id });
      for (const { id } of stopped) await this.#event(tx, id, 'reminders_stopped', {}, now);
    });
    return this.me(playerId);
  }

  /**
   * The order a player's refund request is for: their latest paid pass order (fulfilled, or
   * held in review), or null when they never paid for one.
   */
  async refundableOrder(playerId: string): Promise<string | null> {
    const [order] = await this.#db
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.playerId, playerId),
          eq(purchaseOrders.kind, 'subscription'),
          inArray(purchaseOrders.status, ['fulfilled', 'review']),
        ),
      )
      .orderBy(desc(purchaseOrders.createdAt))
      .limit(1);
    return order?.id ?? null;
  }

  async #latestRefund(playerId: string): Promise<SubscriptionRefundView | null> {
    const [r] = await this.#db
      .select({
        orderId: refundRecords.orderId,
        status: refundRecords.status,
        createdAt: refundRecords.createdAt,
      })
      .from(refundRecords)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, refundRecords.orderId))
      .where(and(eq(purchaseOrders.playerId, playerId), eq(purchaseOrders.kind, 'subscription')))
      .orderBy(desc(refundRecords.createdAt))
      .limit(1);
    return r
      ? { orderId: r.orderId, status: r.status, requestedAt: r.createdAt.toISOString() }
      : null;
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
  async #settle(
    tx: Transaction,
    state: Classified,
    now: Date,
  ): Promise<{ state: Classified; counts: SettleCounts }> {
    const counts: SettleCounts = { expired: 0, graced: 0, activated: 0 };
    for (const r of state.ended) {
      await tx
        .update(subscriptions)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(subscriptions.id, r.id));
      await this.#event(tx, r.id, 'expired', {}, now);
      counts.expired++;
    }
    const live = state.live;
    if (live) {
      const status = live.periodEnd.getTime() <= now.getTime() ? 'grace' : 'active';
      if (live.status !== status) {
        await tx
          .update(subscriptions)
          .set({ status, updatedAt: now })
          .where(eq(subscriptions.id, live.id));
        if (live.status === 'pending') {
          await this.#event(tx, live.id, 'activated', {}, now);
          counts.activated++;
        }
        if (status === 'grace') {
          await this.#event(tx, live.id, 'grace', {}, now);
          counts.graced++;
        }
      }
      return { state: { ...state, live: { ...live, status }, ended: [] }, counts };
    }
    return { state: { ...state, ended: [] }, counts };
  }

  /**
   * Hourly (Backend PRD §11 jobs): moves passes along in time — active → grace → expired, a
   * queued pass to active when its turn comes — then flags renewal reminders. Each player is
   * settled in their own transaction under the same lock as purchases. `playerIds` narrows
   * the sweep (tests sharing one database); the job sweeps everyone.
   */
  async runLifecycle(
    opts: { limit?: number; playerIds?: readonly string[] } = {},
  ): Promise<LifecycleResult> {
    const { limit = 500, playerIds } = opts;
    const now = this.#now();
    if (playerIds?.length === 0) {
      return { players: [], expired: 0, graced: 0, activated: 0, reminded: 0 };
    }
    const until = sql`coalesce(${subscriptions.graceUntil}, ${subscriptions.periodEnd})`;
    const due = await this.#db
      .selectDistinct({ playerId: subscriptions.playerId })
      .from(subscriptions)
      .where(
        and(
          inArray(subscriptions.status, [...OPEN_STATUSES]),
          playerIds ? inArray(subscriptions.playerId, [...playerIds]) : undefined,
          or(
            lte(until, now),
            and(eq(subscriptions.status, 'active'), lte(subscriptions.periodEnd, now)),
            and(eq(subscriptions.status, 'pending'), lte(subscriptions.periodStart, now)),
          ),
        ),
      )
      .limit(limit);
    const result: LifecycleResult = {
      players: [],
      expired: 0,
      graced: 0,
      activated: 0,
      reminded: 0,
    };
    for (const { playerId } of due) {
      const counts = await this.#db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`subscriptions:${playerId}`}))`,
        );
        const rows = await this.#rows(tx, playerId);
        return (await this.#settle(tx, classify(rows, now), now)).counts;
      });
      if (counts.expired + counts.graced + counts.activated > 0) result.players.push(playerId);
      result.expired += counts.expired;
      result.graced += counts.graced;
      result.activated += counts.activated;
    }
    result.reminded = await this.#flagReminders(now, limit, playerIds);
    return result;
  }

  /**
   * Flags the last pass of each chain once it is within `reminderDays` of its end (and
   * reminders are on). Idempotent per period end: a renewal moves the end, so the new end
   * is flagged in its turn.
   */
  async #flagReminders(now: Date, limit: number, playerIds?: readonly string[]): Promise<number> {
    const only = playerIds
      ? sql`and s.player_id in (${sql.join(
          playerIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``;
    const days = this.#o.reminderDays ?? 3;
    const due = await this.#db.execute<{ id: string; period_end: Date }>(sql`
      select s.id, s.period_end from ${subscriptions} s
      where s.status in ('pending', 'active', 'grace')
        and s.reminders_enabled
        and s.period_end - make_interval(days => ${days}) <= ${now}
        and coalesce(s.grace_until, s.period_end) > ${now}
        and s.reminder_period_end is distinct from s.period_end
        ${only}
        and not exists (
          select 1 from ${subscriptions} n
          where n.player_id = s.player_id and n.id <> s.id
            and n.status = 'pending' and n.period_start >= s.period_end)
      limit ${limit}`);
    let flagged = 0;
    for (const row of due.rows) {
      const periodEnd = new Date(row.period_end);
      await this.#db.transaction(async (tx) => {
        const updated = await tx
          .update(subscriptions)
          .set({ reminderPeriodEnd: periodEnd, remindedAt: now, updatedAt: now })
          .where(
            and(
              eq(subscriptions.id, row.id),
              eq(subscriptions.periodEnd, periodEnd),
              sql`${subscriptions.reminderPeriodEnd} is distinct from ${subscriptions.periodEnd}`,
            ),
          )
          .returning({ id: subscriptions.id });
        if (updated.length === 0) return;
        await this.#event(
          tx,
          row.id,
          'reminder_flagged',
          { periodEnd: periodEnd.toISOString() },
          now,
        );
        flagged++;
      });
    }
    return flagged;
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
