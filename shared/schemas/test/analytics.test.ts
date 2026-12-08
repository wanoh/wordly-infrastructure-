import { describe, expect, it } from 'vitest';
import { ANALYTICS_EVENT_NAMES, AnalyticsEvent } from '../src/index.js';

describe('AnalyticsEvent', () => {
  it('covers every declared event name', () => {
    const names = AnalyticsEvent.options.map((o) => o.shape.name.value);
    expect([...names].sort()).toEqual([...ANALYTICS_EVENT_NAMES].sort());
  });

  it('accepts known events with fixed properties', () => {
    expect(AnalyticsEvent.safeParse({ name: 'landing_viewed', props: {} }).success).toBe(true);
    expect(
      AnalyticsEvent.safeParse({
        name: 'client_error',
        props: { kind: 'render', digest: 'abc123', route: '/match/[id]' },
      }).success,
    ).toBe(true);
  });

  it('refuses free text, unknown properties and unknown names', () => {
    const bad = [
      { name: 'landing_viewed', props: { address: '0xabc' } },
      { name: 'client_error', props: { kind: 'render', message: 'boom for alice@example.com' } },
      { name: 'client_error', props: { kind: 'render', route: '/r/ABCD?x=1' } },
      { name: 'client_error', props: { kind: 'render', digest: 'has space' } },
      { name: 'made_up', props: {} },
    ];
    for (const event of bad) expect(AnalyticsEvent.safeParse(event).success).toBe(false);
  });
});

describe('auth analytics', () => {
  it('accepts fixed results only', () => {
    expect(
      AnalyticsEvent.safeParse({
        name: 'auth_result',
        props: { result: 'error', detail: 'rate_limited' },
      }).success,
    ).toBe(true);
    expect(
      AnalyticsEvent.safeParse({ name: 'proof_result', props: { result: 'confirmed' } }).success,
    ).toBe(true);
    expect(
      AnalyticsEvent.safeParse({ name: 'auth_result', props: { result: 'error', detail: '0xabc' } })
        .success,
    ).toBe(false);
    expect(
      AnalyticsEvent.safeParse({
        name: 'proof_result',
        props: { result: 'confirmed', txHash: '0x1' },
      }).success,
    ).toBe(false);
  });
});

describe('gameplay events', () => {
  it('accepts mode/result/attempts only', () => {
    expect(
      AnalyticsEvent.safeParse({
        name: 'game_finished',
        props: { mode: 'daily', result: 'won', attempts: 3 },
      }).success,
    ).toBe(true);
    expect(
      AnalyticsEvent.safeParse({
        name: 'game_finished',
        props: { mode: 'daily', result: 'won', attempts: 3, answer: 'CRANE' },
      }).success,
    ).toBe(false);
    expect(
      AnalyticsEvent.safeParse({
        name: 'result_shared',
        props: { mode: 'practice', method: 'clipboard' },
      }).success,
    ).toBe(true);
  });
});
