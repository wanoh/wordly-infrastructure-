import { describe, expect, it } from 'vitest';
import {
  chain,
  classify,
  convertedDays,
  DAY_MS,
  planPeriod,
  type PassPurchase,
  type PassRow,
} from '../src/modules/subscriptions/period-plan.ts';

const NOW = new Date('2026-12-25T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY_MS);

const PLUS: PassPurchase = {
  planId: 'plus',
  rank: 1,
  planVersionId: 'plus-v2',
  priceMinor: 300n,
  periodDays: 30,
};
const CHAMPION: PassPurchase = {
  planId: 'champion',
  rank: 2,
  planVersionId: 'champion-v2',
  priceMinor: 600n,
  periodDays: 30,
};

const row = (over: Partial<PassRow> & Pick<PassRow, 'id'>): PassRow => ({
  planId: 'plus',
  rank: 1,
  planVersionId: 'plus-v2',
  priceMinor: 300n,
  periodDays: 30,
  status: 'active',
  periodStart: at(-10),
  periodEnd: at(20),
  graceUntil: at(23),
  ...over,
});

const plan = (
  rows: PassRow[],
  purchase: PassPurchase,
  futurePeriods: Record<string, number> = {},
  maxQueued = 3,
) =>
  planPeriod({
    state: classify(rows, NOW),
    purchase,
    now: NOW,
    futurePeriods: new Map(Object.entries(futurePeriods)),
    maxQueued,
  });

describe('classify', () => {
  it('splits live, queued and ended rows', () => {
    const live = row({ id: 'live' });
    const queued = row({ id: 'q', status: 'pending', periodStart: at(20), periodEnd: at(50) });
    const ended = row({ id: 'old', periodStart: at(-60), periodEnd: at(-30), graceUntil: at(-27) });
    const c = classify([queued, ended, live], NOW);
    expect(c.live?.id).toBe('live');
    expect(c.queued.map((r) => r.id)).toEqual(['q']);
    expect(c.ended.map((r) => r.id)).toEqual(['old']);
  });

  it('counts grace as live, and a started queued row as live', () => {
    const grace = row({ id: 'g', periodEnd: at(-1), graceUntil: at(2) });
    expect(classify([grace], NOW).live?.id).toBe('g');
    const started = row({ id: 'p', status: 'pending', periodStart: at(-1), periodEnd: at(29) });
    expect(classify([started], NOW).live?.id).toBe('p');
  });
});

describe('planPeriod', () => {
  it('starts a new pass now when none is live', () => {
    expect(plan([], PLUS)).toEqual({ effect: 'new', startsAt: NOW, endsAt: at(30) });
  });

  it('stacks the same plan after the current end', () => {
    const live = row({ id: 'live' });
    expect(plan([live], PLUS)).toMatchObject({
      effect: 'stack',
      startsAt: at(20),
      endsAt: at(50),
    });
  });

  it('renews from now when the pass is in grace', () => {
    const live = row({ id: 'live', periodEnd: at(-1), graceUntil: at(2) });
    expect(plan([live], PLUS)).toMatchObject({ effect: 'stack', startsAt: NOW, endsAt: at(30) });
  });

  it('refuses a fourth queued period', () => {
    const live = row({ id: 'live', periodEnd: at(80) });
    // Two stacked periods already wait: the new one makes three (allowed), not four.
    expect(plan([live], PLUS, { live: 2 })).toMatchObject({ effect: 'stack' });
    expect(plan([live], PLUS, { live: 3 })).toEqual({ refused: 'queue_full', maxQueued: 3 });
  });

  it('upgrades now and converts remaining value pro rata', () => {
    // 20 days of Plus at $3/30d = $2 of value; Champion is $6/30d → 10 days.
    const live = row({ id: 'live' });
    expect(plan([live], CHAMPION)).toEqual({
      effect: 'upgrade',
      from: live,
      convertedDays: 10,
      startsAt: NOW,
      paidStartsAt: at(10),
      endsAt: at(40),
    });
  });

  it('a lapsed pass of another plan converts nothing and is replaced', () => {
    const grace = row({ id: 'g', periodEnd: at(-1), graceUntil: at(2) });
    expect(plan([grace], CHAMPION)).toEqual({ effect: 'new', startsAt: NOW, endsAt: at(30) });
  });

  it('queues a downgrade after the current pass and its queue', () => {
    const live = row({ id: 'live', planId: 'champion', rank: 2, planVersionId: 'champion-v2' });
    expect(plan([live], PLUS)).toEqual({
      effect: 'downgrade',
      extend: null,
      startsAt: at(20),
      endsAt: at(50),
    });
    const queued = row({ id: 'q', status: 'pending', periodStart: at(20), periodEnd: at(50) });
    expect(plan([live, queued], PLUS, { q: 1 })).toMatchObject({
      effect: 'downgrade',
      extend: queued,
      startsAt: at(50),
      endsAt: at(80),
    });
  });
});

describe('convertedDays', () => {
  it('floors to whole days and ignores unpriced passes', () => {
    expect(convertedDays(20 * DAY_MS, { priceMinor: 300n, periodDays: 30 }, CHAMPION)).toBe(10);
    expect(convertedDays(20 * DAY_MS - 1, { priceMinor: 300n, periodDays: 30 }, CHAMPION)).toBe(9);
    expect(convertedDays(20 * DAY_MS, { priceMinor: null, periodDays: 30 }, CHAMPION)).toBe(0);
    expect(convertedDays(-5, { priceMinor: 300n, periodDays: 30 }, CHAMPION)).toBe(0);
  });
});

describe('chain', () => {
  it('lays rows end to start and gives grace to the last only', () => {
    const out = chain(
      [
        { id: 'a', periodStart: at(0), periodEnd: at(40) },
        { id: 'b', periodStart: at(20), periodEnd: at(50) },
      ],
      3,
    );
    expect(out).toEqual([
      { id: 'a', periodStart: at(0), periodEnd: at(40), graceUntil: at(40), shiftMs: 0 },
      { id: 'b', periodStart: at(40), periodEnd: at(70), graceUntil: at(73), shiftMs: 20 * DAY_MS },
    ]);
  });
});
