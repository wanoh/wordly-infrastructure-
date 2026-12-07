import { describe, expect, it } from 'vitest';
import { segmentAt } from '../src/lib/path-segment';

describe('segmentAt', () => {
  it('returns the decoded segment', () => {
    expect(segmentAt('/profile/alice', 1)).toBe('alice');
    expect(segmentAt('/r/AB%20CD/', 1)).toBe('AB CD');
  });

  it('returns null for the placeholder, missing segments and bad encoding', () => {
    expect(segmentAt('/r/_', 1)).toBeNull();
    expect(segmentAt('/r', 1)).toBeNull();
    expect(segmentAt('/r/%E0%A4%A', 1)).toBeNull();
  });
});
