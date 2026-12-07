import { describe, expect, it } from 'vitest';
import { drainEvents, track } from '../src/analytics/track';

describe('analytics stub', () => {
  it('buffers events in memory, keeping the newest 50', () => {
    for (let i = 0; i < 60; i++) track({ name: 'landing_viewed', props: {} });
    track({ name: 'client_error', props: { kind: 'render' } });
    const events = drainEvents();
    expect(events).toHaveLength(50);
    expect(events.at(-1)).toEqual({ name: 'client_error', props: { kind: 'render' } });
    expect(drainEvents()).toEqual([]);
  });
});
