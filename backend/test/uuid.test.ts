import { Uuid } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { uuidv7, uuidv7Timestamp } from '../src/lib/uuid.ts';

describe('uuidv7', () => {
  it('has version 7 and the RFC variant', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Uuid.safeParse(id).success).toBe(true);
  });

  it('embeds the millisecond timestamp', () => {
    const now = Date.UTC(2026, 11, 2, 10, 0, 0, 123);
    expect(uuidv7Timestamp(uuidv7(now))).toBe(now);
    expect(uuidv7Timestamp(uuidv7(2 ** 48 - 1))).toBe(2 ** 48 - 1);
  });

  it('sorts by creation time across milliseconds', () => {
    const ids = [3, 1, 2].map((offset) => uuidv7(1_700_000_000_000 + offset));
    expect([...ids].sort()).toEqual([ids[1], ids[2], ids[0]]);
  });

  it('is unique', () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => uuidv7(1_700_000_000_000)));
    expect(ids.size).toBe(10_000);
  });

  it.each([-1, 2 ** 48, 1.5, Number.NaN])('rejects timestamp %s', (ts) => {
    expect(() => uuidv7(ts)).toThrow(RangeError);
  });
});
