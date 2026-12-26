import type {
  CosmeticCollection,
  Features,
  MySubscriptionView,
  PlanId,
  PlanVersionView,
  SubscriptionPreview,
} from '@wordplay/schemas';
import { fill } from '@wordplay/ui';
import type messages from '../../messages/en.json';

/**
 * What the plans screen shows, from server responses only (CLAUDE.md rules 1 and 7):
 * prices, periods and features come from `GET /subscriptions/plans`; dates and the effect
 * of a purchase from `/subscriptions/me` and the checkout preview. Button wording guesses
 * nothing the server will not confirm in its preview.
 */

export type PlansLabels = (typeof messages)['plans'];
type FeatureLabels = PlansLabels['features'];

/** Feature lines of a plan, in comparison order. */
export function featureLines(f: Features, t: FeatureLabels): string[] {
  const practice = f['practice.daily_limit'];
  const rooms = f['rooms.create_daily_limit'];
  return [
    practice === null ? t.practiceUnlimited : fill(t.practiceLimit, { n: practice }),
    rooms === null ? t.roomsUnlimited : fill(t.roomsLimit, { n: rooms }),
    t.stats[f['stats.level']],
    t.formats[f['formats.allowed']],
    fill(t.history, { days: f['history.days'] }),
    t.cosmetics[topCollection(f['cosmetics.collections'])],
    t.customization[f['rooms.customization']],
  ];
}

const COLLECTION_ORDER: readonly CosmeticCollection[] = ['standard', 'plus', 'premium'];

function topCollection(list: readonly CosmeticCollection[]): CosmeticCollection {
  let top: CosmeticCollection = 'standard';
  for (const c of list) if (COLLECTION_ORDER.indexOf(c) > COLLECTION_ORDER.indexOf(top)) top = c;
  return top;
}

/** Explorer is free; a paid plan without a price (D-04) is "coming soon" (null). */
export function displayPrice(plan: PlanVersionView): number | null {
  return plan.planId === 'explorer' ? 0 : plan.priceMinor;
}

export type PlanAction =
  | { kind: 'current' }
  | { kind: 'none' }
  | { kind: 'unavailable' }
  | { kind: 'sign_in' }
  | { kind: 'buy' | 'renew' | 'upgrade' | 'downgrade' };

/**
 * The call to action on a plan card. The current plan (by `/me`) renews; a higher rank
 * upgrades, a lower one queues. The checkout preview is the authoritative answer.
 */
export function planAction(
  plan: PlanVersionView,
  plans: readonly PlanVersionView[],
  me: MySubscriptionView | undefined,
  signedIn: boolean,
): PlanAction {
  const current: PlanId = me?.plan ?? 'explorer';
  if (plan.planId === 'explorer') return { kind: current === 'explorer' ? 'current' : 'none' };
  if (!plan.purchasable) return { kind: 'unavailable' };
  if (!signedIn) return { kind: 'sign_in' };
  if (current === 'explorer') return { kind: 'buy' };
  if (plan.planId === current) return { kind: 'renew' };
  const rankOf = (id: PlanId) => plans.find((p) => p.planId === id)?.rank ?? 0;
  return { kind: plan.rank > rankOf(current) ? 'upgrade' : 'downgrade' };
}

export type DateFormat = (iso: string) => string;

/** "Plus until 3 Jan" or the grace wording; null without a pass. */
export function passLine(
  me: MySubscriptionView,
  t: PlansLabels['pass'],
  planName: (id: PlanId) => string,
  date: DateFormat,
): string | null {
  if (me.status === null || me.periodEnd === null) return null;
  const plan = planName(me.plan);
  if (me.status === 'grace') {
    return fill(t.grace, {
      plan,
      ended: date(me.periodEnd),
      date: date(me.graceUntil ?? me.periodEnd),
    });
  }
  return fill(t.active, { plan, date: date(me.periodEnd) });
}

export function queuedLines(
  me: MySubscriptionView,
  t: PlansLabels['pass'],
  planName: (id: PlanId) => string,
  date: DateFormat,
): string[] {
  return me.queuedPeriods.map((q) =>
    fill(q.source === 'upgrade_conversion' ? t.queuedConverted : t.queued, {
      plan: planName(q.planId),
      start: date(q.startsAt),
      end: date(q.endsAt),
      days: q.days,
    }),
  );
}

/** The server's preview in words (MiniPay PRD §8: the conversion comes from the backend). */
export function previewLine(
  preview: SubscriptionPreview,
  periodDays: number,
  t: PlansLabels['sheet']['effect'],
  planName: (id: PlanId) => string,
  date: DateFormat,
): string {
  const values = {
    start: date(preview.startsAt),
    end: date(preview.endsAt),
    days: periodDays,
    converted: preview.convertedDays,
    plan: planName(preview.planId),
  };
  switch (preview.effect) {
    case 'new':
      return fill(t.new, values);
    case 'stack':
      return fill(t.stack, values);
    case 'upgrade':
      return fill(preview.convertedDays > 0 ? t.upgrade : t.upgradeNothing, values);
    case 'downgrade':
      return fill(t.downgrade, values);
  }
}

export function dateFormat(locale: string): DateFormat {
  const f = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  return (iso) => f.format(new Date(iso));
}
