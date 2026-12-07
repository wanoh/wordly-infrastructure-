import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { PALETTE_BOOT_SCRIPT, PALETTE_KEY } from '../src/settings/palette';

function runBoot(stored: string | null, throws = false) {
  const root = { dataset: {} as Record<string, string> };
  const localStorage = {
    getItem: (key: string) => {
      if (throws) throw new Error('blocked');
      return key === PALETTE_KEY ? stored : null;
    },
  };
  runInNewContext(PALETTE_BOOT_SCRIPT, { localStorage, document: { documentElement: root } });
  return root.dataset;
}

describe('palette boot script', () => {
  it('applies the saved colour-blind palette before first paint', () => {
    expect(runBoot('contrast')).toEqual({ palette: 'contrast' });
  });

  it('does nothing by default or when storage is blocked', () => {
    expect(runBoot(null)).toEqual({});
    expect(runBoot('weird')).toEqual({});
    expect(runBoot('contrast', true)).toEqual({});
  });
});
