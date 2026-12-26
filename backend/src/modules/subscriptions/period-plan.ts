import type { PlanId, SubscriptionEffect, SubscriptionStatus } from '@wordplay/schemas';

/**
 * Pure pass arithmetic for `applyPaidPeriod` (Backend PRD §11, General PRD §12). The service
 * loads rows, asks these functions what to do, and writes the answer in one transaction.
 *
 * Model: one `subscriptions` row per plan version's contiguous coverage. The live row is the
 * one covering now; a downgrade queues a `pending` row after it. Rows are chained end to
 * start; only the last row of the chain gets the grace period (a successor follows the
 * others immediately).
 */

export const DAY_MS = 86_400_000;

export interface PassRow {
  id: string;
  planId: PlanId;
  rank: number;
  planVersionId: string;
  /** The version's price (what a period of it cost), null for unpriced versions. */
  priceMinor: bigint | null;
  periodDays: number | null;
  status: SubscriptionStatus;
  periodStart: Date;
  periodEnd: Date;
  graceUntil: Date | null;
}

export interface PassPurchase {
  planId: PlanId;
  rank: number;
  planVersionId: string;
  priceMinor: bigint;
  periodDays: number;
}

const liveUntil = (r: PassRow) => r.graceUntil ?? r.periodEnd;

export interface Classified {
  /** Covers now (period or grace). */
  live: PassRow | null;
  /** Starts later, in chain order. */
  queued: PassRow[];
  /** Over (end of grace passed) but not yet marked expired. */
  ended: PassRow[];
}

/** Sorts the player's open rows (pending / active / grace) by where they sit in time. */
export function classify(rows: readonly PassRow[], now: Date): Classified {
  const t = now.getTime();
  const ended: PassRow[] = [];
  const covering: PassRow[] = [];
  const queued: PassRow[] = [];
  for (const r of rows) {
    if (liveUntil(r).getTime() <= t) ended.push(r);
    else if (r.periodStart.getTime() <= t) covering.push(r);
    else queued.push(r);
  }
  // Chained rows never overlap; if they ever did, the latest-started one is in force.
  covering.sort((a, b) => b.periodStart.getTime() - a.periodStart.getTime());
  const [live = null, ...older] = covering;
  queued.sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
  return { live, queued, ended: [...ended, ...older] };
}

/**
 * Upgrade conversion: `floor(remainingDays × oldDailyPrice / newDailyPrice)` whole days, in
 * exact integer arithmetic (remaining time counted to the millisecond). An unpriced old
 * version (admin grant) converts to nothing.
 */
export function convertedDays(
  remainingMs: number,
  from: { priceMinor: bigint | null; periodDays: number | null },
  to: { priceMinor: bigint; periodDays: number },
): number {
  if (remainingMs <= 0 || from.priceMinor === null || from.periodDays === null) return 0;
  const num = BigInt(Math.floor(remainingMs)) * from.priceMinor * BigInt(to.periodDays);
  const den = BigInt(DAY_MS) * BigInt(from.periodDays) * to.priceMinor;
  return Number(num / den);
}

export type PeriodPlan =
  | { effect: 'new'; startsAt: Date; endsAt: Date }
  | { effect: 'stack'; row: PassRow; startsAt: Date; endsAt: Date }
  | {
      effect: 'upgrade';
      from: PassRow;
      convertedDays: number;
      startsAt: Date;
      /** End of the converted days = start of the paid period. */
      paidStartsAt: Date;
      endsAt: Date;
    }
  | { effect: 'downgrade'; extend: PassRow | null; startsAt: Date; endsAt: Date };

export type PlanOutcome = PeriodPlan | { refused: 'queue_full'; maxQueued: number };

export interface PlanInput {
  state: Classified;
  purchase: PassPurchase;
  now: Date;
  /** Periods starting after now, per row id (stacked periods of the live row included). */
  futurePeriods: ReadonlyMap<string, number>;
  /** "Stack ≤ 3" (Backend PRD §11): periods that may start after now, the new one included. */
  maxQueued: number;
}

const plus = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS);

/** What paying for `purchase` does now. Never writes; the service applies it. */
export function planPeriod(input: PlanInput): PlanOutcome {
  const { state, purchase, now, futurePeriods, maxQueued } = input;
  const { live, queued } = state;
  const future = (rows: readonly PassRow[]) =>
    rows.reduce((n, r) => n + (futurePeriods.get(r.id) ?? 0), 0);
  const queuedCount = future(queued);
  const t = now.getTime();
  const inGrace = live !== null && live.periodEnd.getTime() <= t;

  let plan: PeriodPlan;
  let after: number;
  if (live === null || (inGrace && live.planId !== purchase.planId)) {
    // Nothing in force (or a lapsed pass of another plan): a new pass from now.
    plan = { effect: 'new', startsAt: now, endsAt: plus(now, purchase.periodDays) };
    after = queuedCount;
  } else if (live.planId === purchase.planId) {
    // Renewal: after the current pass (from now when it is in grace).
    const startsAt = inGrace ? now : live.periodEnd;
    plan = { effect: 'stack', row: live, startsAt, endsAt: plus(startsAt, purchase.periodDays) };
    after = queuedCount + (futurePeriods.get(live.id) ?? 0) + (startsAt.getTime() > t ? 1 : 0);
  } else if (purchase.rank > live.rank) {
    const days = convertedDays(live.periodEnd.getTime() - t, live, purchase);
    const paidStartsAt = plus(now, days);
    plan = {
      effect: 'upgrade',
      from: live,
      convertedDays: days,
      startsAt: now,
      paidStartsAt,
      endsAt: plus(paidStartsAt, purchase.periodDays),
    };
    after = queuedCount + (days > 0 ? 1 : 0);
  } else {
    const last = queued.at(-1) ?? live;
    const startsAt = last.periodEnd;
    const extend = last !== live && last.planVersionId === purchase.planVersionId ? last : null;
    plan = {
      effect: 'downgrade',
      extend,
      startsAt,
      endsAt: plus(startsAt, purchase.periodDays),
    };
    after = queuedCount + (futurePeriods.get(live.id) ?? 0) + 1;
  }
  if (after > maxQueued) return { refused: 'queue_full', maxQueued };
  return plan;
}

export interface ChainSlot {
  id: string;
  periodStart: Date;
  periodEnd: Date;
}

export interface ChainUpdate {
  id: string;
  periodStart: Date;
  periodEnd: Date;
  graceUntil: Date;
  /** How far this row's periods move (ms); 0 when they stay. */
  shiftMs: number;
}

/**
 * Lays `rows` end to start from the first one (which stays where it is), keeping each
 * row's length. Every row but the last ends without grace (a successor follows); the last
 * gets `graceDays`.
 */
export function chain(rows: readonly ChainSlot[], graceDays: number): ChainUpdate[] {
  const out: ChainUpdate[] = [];
  let cursor: Date | null = null;
  rows.forEach((r, i) => {
    const length = r.periodEnd.getTime() - r.periodStart.getTime();
    const start: Date = cursor ?? r.periodStart;
    const end = new Date(start.getTime() + length);
    const last = i === rows.length - 1;
    out.push({
      id: r.id,
      periodStart: start,
      periodEnd: end,
      graceUntil: last ? plus(end, graceDays) : end,
      shiftMs: start.getTime() - r.periodStart.getTime(),
    });
    cursor = end;
  });
  return out;
}

/** The effect a plan reports to clients. */
export const effectOf = (p: PeriodPlan): SubscriptionEffect => p.effect;
