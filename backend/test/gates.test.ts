import {
  FORMAT_OF_TIER,
  customizationIncludes,
  formatsInclude,
  type Features,
  type FormatsTier,
} from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/http/errors.ts';
import { decodeCursor, encodeCursor } from '../src/modules/matches/match-history.ts';
import {
  requireCustomization,
  requireFormat,
  requiredCustomization,
} from '../src/modules/subscriptions/gates.ts';

const reader = (formats: FormatsTier) => ({
  feature: <K extends keyof Features>(_playerId: string, key: K) => {
    if (key !== 'formats.allowed') throw new Error(`unexpected ${key}`);
    return Promise.resolve(formats as Features[K]);
  },
});

describe('tier ordering', () => {
  it('formats: core ⊂ expanded ⊂ all', () => {
    expect(formatsInclude('core', 'core')).toBe(true);
    expect(formatsInclude('core', 'expanded')).toBe(false);
    expect(formatsInclude('expanded', 'core')).toBe(true);
    expect(formatsInclude('expanded', 'all')).toBe(false);
    expect(formatsInclude('all', 'all')).toBe(true);
  });

  it('customization: basic ⊂ expanded ⊂ advanced', () => {
    expect(customizationIncludes('basic', 'expanded')).toBe(false);
    expect(customizationIncludes('expanded', 'expanded')).toBe(true);
    expect(customizationIncludes('advanced', 'basic')).toBe(true);
  });

  it("a game's format follows its min tier", () => {
    expect(FORMAT_OF_TIER).toEqual({ explorer: 'core', plus: 'expanded', champion: 'all' });
  });
});

describe('requireFormat', () => {
  it.each([
    ['core', 'explorer', true],
    ['core', 'plus', false],
    ['expanded', 'plus', true],
    ['expanded', 'champion', false],
    ['all', 'champion', true],
  ] as const)('%s plan, %s game → allowed %s', async (plan, game, allowed) => {
    const run = requireFormat(reader(plan), 'p', game);
    if (allowed) {
      await expect(run).resolves.toBeUndefined();
    } else {
      await expect(run).rejects.toMatchObject({
        code: 'ENTITLEMENT_REQUIRED',
        details: { feature: 'formats.allowed', required: FORMAT_OF_TIER[game] },
      });
      await expect(run).rejects.toBeInstanceOf(AppError);
    }
  });

  it('refuses a game with an unknown tier rather than opening it', async () => {
    await expect(requireFormat(reader('all'), 'p', 'legend')).rejects.toThrow();
  });
});

describe('room customization', () => {
  it('default settings need only basic, and never read entitlements', async () => {
    expect(requiredCustomization({})).toBe('basic');
    const never = {
      feature: () => Promise.reject(new Error('should not be read')),
    };
    await expect(requireCustomization(never, 'p', {})).resolves.toBeUndefined();
  });
});

describe('match history cursor', () => {
  it('round-trips and rejects anything else', () => {
    const c = { endedAt: new Date('2035-01-02T03:04:05.678Z'), id: crypto.randomUUID() };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    for (const bad of ['', 'bm9wZQ', Buffer.from('1.2.3').toString('base64url')]) {
      expect(() => decodeCursor(bad)).toThrow(AppError);
    }
  });
});
