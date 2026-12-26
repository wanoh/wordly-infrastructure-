import type {
  Features,
  MySubscriptionView,
  PlanVersionView,
  SubscriptionPreview,
} from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import messages from '../messages/en.json';
import {
  displayPrice,
  featureLines,
  passLine,
  planAction,
  previewLine,
  queuedLines,
} from '../src/plans/model';

const t = messages.plans;
const iso = (d: string) => `${d}T00:00:00.000Z`;
const date = (s: string) => s.slice(0, 10);
const names = { explorer: 'Explorer', plus: 'Plus', champion: 'Champion' } as const;
const planName = (id: keyof typeof names) => names[id];

const EXPLORER: Features = {
  'practice.daily_limit': 10,
  'rooms.create_daily_limit': 3,
  'stats.level': 'basic',
  'formats.allowed': 'core',
  'history.days': 30,
  'cosmetics.collections': ['standard'],
  'rooms.customization': 'basic',
};

const plan = (over: Partial<PlanVersionView>): PlanVersionView => ({
  planVersionId: '0190a5c4-0000-7000-8000-000000000001',
  planId: 'explorer',
  name: 'Explorer',
  rank: 0,
  version: 'v1',
  priceMinor: null,
  currency: null,
  periodDays: null,
  purchasable: false,
  features: EXPLORER,
  ...over,
});
const explorer = plan({});
const plus = plan({
  planVersionId: '0190a5c4-0000-7000-8000-000000000002',
  planId: 'plus',
  name: 'Plus',
  rank: 1,
  priceMinor: 300,
  currency: 'USD',
  periodDays: 30,
  purchasable: true,
});
const champion = plan({
  planVersionId: '0190a5c4-0000-7000-8000-000000000003',
  planId: 'champion',
  name: 'Champion',
  rank: 2,
  priceMinor: 600,
  currency: 'USD',
  periodDays: 30,
  purchasable: true,
});
const plans = [explorer, plus, champion];

const me = (over: Partial<MySubscriptionView>): MySubscriptionView => ({
  plan: 'explorer',
  status: null,
  periodEnd: null,
  graceUntil: null,
  queuedPeriods: [],
  remindersEnabled: true,
  renewalReminder: null,
  refundRequest: null,
  ...over,
});

describe('featureLines', () => {
  it('words every feature from the API values', () => {
    expect(featureLines(EXPLORER, t.features)).toEqual([
      '10 practice puzzles a day',
      'Create 3 rooms a day',
      'Basic statistics',
      'Core game formats',
      '30-day match history',
      'Standard cosmetics',
      'Basic room customization',
    ]);
    const lines = featureLines(
      {
        ...EXPLORER,
        'practice.daily_limit': null,
        'rooms.create_daily_limit': null,
        'cosmetics.collections': ['standard', 'plus', 'premium'],
      },
      t.features,
    );
    expect(lines.slice(0, 2)).toEqual(['Unlimited practice', 'Create unlimited rooms']);
    expect(lines).toContain('Premium cosmetics collections');
  });
});

describe('displayPrice', () => {
  it('Explorer is free, an unpriced pass is coming soon', () => {
    expect(displayPrice(explorer)).toBe(0);
    expect(displayPrice(plus)).toBe(300);
    expect(displayPrice({ ...plus, priceMinor: null })).toBeNull();
  });
});

describe('planAction', () => {
  it('follows the plan in force and sign-in', () => {
    const none = me({});
    expect(planAction(explorer, plans, none, true)).toEqual({ kind: 'current' });
    expect(planAction(plus, plans, none, true)).toEqual({ kind: 'buy' });
    expect(planAction(plus, plans, none, false)).toEqual({ kind: 'sign_in' });
    expect(planAction({ ...plus, purchasable: false }, plans, none, true)).toEqual({
      kind: 'unavailable',
    });

    const onPlus = me({ plan: 'plus', status: 'active' });
    expect(planAction(explorer, plans, onPlus, true)).toEqual({ kind: 'none' });
    expect(planAction(plus, plans, onPlus, true)).toEqual({ kind: 'renew' });
    expect(planAction(champion, plans, onPlus, true)).toEqual({ kind: 'upgrade' });
    const onChampion = me({ plan: 'champion', status: 'active' });
    expect(planAction(plus, plans, onChampion, true)).toEqual({ kind: 'downgrade' });
  });
});

describe('pass lines', () => {
  it('active, grace, and none', () => {
    expect(passLine(me({}), t.pass, planName, date)).toBeNull();
    expect(
      passLine(
        me({ plan: 'plus', status: 'active', periodEnd: iso('2027-01-25') }),
        t.pass,
        planName,
        date,
      ),
    ).toBe('Plus until 2027-01-25');
    expect(
      passLine(
        me({
          plan: 'plus',
          status: 'grace',
          periodEnd: iso('2027-01-25'),
          graceUntil: iso('2027-01-28'),
        }),
        t.pass,
        planName,
        date,
      ),
    ).toBe('Plus ended 2027-01-25. Your benefits stay until 2027-01-28: renew to keep them.');
  });

  it('queued periods say where converted days came from', () => {
    const view = me({
      queuedPeriods: [
        {
          planId: 'champion',
          startsAt: iso('2027-01-05'),
          endsAt: iso('2027-02-04'),
          days: 30,
          source: 'purchase',
        },
        {
          planId: 'plus',
          startsAt: iso('2027-02-04'),
          endsAt: iso('2027-02-14'),
          days: 10,
          source: 'upgrade_conversion',
        },
      ],
    });
    expect(queuedLines(view, t.pass, planName, date)).toEqual([
      'Champion · 2027-01-05 to 2027-02-04 (30 days)',
      'Plus · 2027-02-04 to 2027-02-14 (10 days from your previous pass)',
    ]);
  });
});

describe('previewLine', () => {
  const preview = (over: Partial<SubscriptionPreview>): SubscriptionPreview => ({
    effect: 'new',
    planId: 'champion',
    startsAt: iso('2027-01-01'),
    endsAt: iso('2027-01-31'),
    convertedDays: 0,
    ...over,
  });
  const line = (p: SubscriptionPreview) => previewLine(p, 30, t.sheet.effect, planName, date);

  it('shows the server-computed effect and conversion', () => {
    expect(line(preview({}))).toBe('Starts now and runs until 2027-01-31.');
    expect(line(preview({ effect: 'stack', startsAt: iso('2027-01-31') }))).toContain(
      'Adds 30 days after your current pass',
    );
    expect(line(preview({ effect: 'upgrade', convertedDays: 10, endsAt: iso('2027-02-10') }))).toBe(
      'Starts now. Your remaining time becomes 10 Champion days, then your 30 new days: until 2027-02-10.',
    );
    expect(line(preview({ effect: 'upgrade' }))).toContain('no remaining time');
    expect(line(preview({ effect: 'downgrade', planId: 'plus' }))).toContain(
      'Starts when your current pass ends',
    );
  });
});
