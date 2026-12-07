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
