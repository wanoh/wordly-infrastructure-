import { z } from 'zod';
import { Features, PlanId } from './features.js';
import { PurchaseOrderView, RefundStatus, TokenSymbol } from './payments.js';
import { IsoDateTime, Uuid } from './primitives.js';

/**
 * Prepaid passes (General PRD §12, D-04; Backend PRD §4.6, §5.7, §11). A pass is a one-time
 * payment for `periodDays`; renewal is buying again. The server decides every date and
 * conversion; apps show the preview it returns.
 */

export const SUBSCRIPTION_STATUSES = [
  'pending',
  'active',
  'grace',
  'expired',
  'cancelled',
  'refunded',
] as const;
export const SubscriptionStatus = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.output<typeof SubscriptionStatus>;

export const PERIOD_SOURCES = ['purchase', 'upgrade_conversion', 'admin_grant'] as const;
export const PeriodSource = z.enum(PERIOD_SOURCES);
export type PeriodSource = z.output<typeof PeriodSource>;

/** A plan's current version, as the comparison screen shows it. */
export const PlanVersionView = z.object({
  planVersionId: Uuid,
  planId: PlanId,
  name: z.string().min(1),
  rank: z.int().min(0),
  version: z.string().min(1),
  /** US cents; null = not for sale (Explorer, or no price set yet: D-04). */
  priceMinor: z.int().min(1).nullable(),
  currency: z.literal('USD').nullable(),
  periodDays: z.int().min(1).nullable(),
  purchasable: z.boolean(),
  features: Features,
});
export type PlanVersionView = z.output<typeof PlanVersionView>;

/** `GET /v1/subscriptions/plans`: current versions, by rank (Explorer first). */
export const SubscriptionPlansResponse = z.object({ plans: z.array(PlanVersionView) });
export type SubscriptionPlansResponse = z.output<typeof SubscriptionPlansResponse>;

/** What paying for a pass does to the player's passes (Backend PRD §11 `applyPaidPeriod`). */
export const SUBSCRIPTION_EFFECTS = ['new', 'stack', 'upgrade', 'downgrade'] as const;
export const SubscriptionEffect = z.enum(SUBSCRIPTION_EFFECTS);
export type SubscriptionEffect = z.output<typeof SubscriptionEffect>;

/**
 * - `new`: starts now.
 * - `stack`: same plan; starts when the current pass (and its queue) ends.
 * - `upgrade`: starts now; the current pass's remaining value becomes `convertedDays`.
 * - `downgrade`: queued after the current pass.
 * Computed at checkout for display; recomputed when the payment is confirmed.
 */
export const SubscriptionPreview = z.object({
  effect: SubscriptionEffect,
  planId: PlanId,
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  /** Days converted from the current pass (upgrade only; else 0). */
  convertedDays: z.int().min(0),
});
export type SubscriptionPreview = z.output<typeof SubscriptionPreview>;

/** `POST /v1/subscriptions/checkout` (Idempotency-Key). */
export const SubscriptionCheckoutRequest = z.strictObject({
  planVersionId: Uuid,
  tokenSymbol: TokenSymbol,
});
export type SubscriptionCheckoutRequest = z.output<typeof SubscriptionCheckoutRequest>;

export const SubscriptionCheckoutResponse = z.object({
  order: PurchaseOrderView,
  preview: SubscriptionPreview,
});
export type SubscriptionCheckoutResponse = z.output<typeof SubscriptionCheckoutResponse>;

/** A paid stretch of a pass that has not started yet. */
export const QueuedPeriodView = z.object({
  planId: PlanId,
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  days: z.int().min(0),
  source: PeriodSource,
});
export type QueuedPeriodView = z.output<typeof QueuedPeriodView>;

/**
 * The player's latest refund request for a pass order. Support and finance review it; what
 * an approved pass refund does is not decided yet (D-11), so it stays `requested` until then.
 */
export const SubscriptionRefundView = z.object({
  orderId: Uuid,
  status: RefundStatus,
  requestedAt: IsoDateTime,
});
export type SubscriptionRefundView = z.output<typeof SubscriptionRefundView>;

/** `POST /v1/subscriptions/me/refund-request`: for the player's latest paid pass order. */
export const SubscriptionRefundRequest = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});
export type SubscriptionRefundRequest = z.output<typeof SubscriptionRefundRequest>;

/**
 * `GET /v1/subscriptions/me` (Backend PRD §5.7). `plan` is the plan in force now (Explorer
 * when no pass); the dates are those of the live pass, null without one.
 */
export const MySubscriptionView = z.object({
  plan: PlanId,
  status: SubscriptionStatus.nullable(),
  periodEnd: IsoDateTime.nullable(),
  graceUntil: IsoDateTime.nullable(),
  queuedPeriods: z.array(QueuedPeriodView),
  remindersEnabled: z.boolean(),
  /**
   * In-app renewal banner (General PRD §12: reminders are in-app only), set by the lifecycle
   * job `SUBSCRIPTION_REMINDER_DAYS` before the last pass ends; null when there is nothing
   * to remind (no pass, already renewed, or reminders stopped).
   */
  renewalReminder: z
    .object({ planId: PlanId, periodEnd: IsoDateTime, graceUntil: IsoDateTime.nullable() })
    .nullable(),
  refundRequest: SubscriptionRefundView.nullable(),
});
export type MySubscriptionView = z.output<typeof MySubscriptionView>;
