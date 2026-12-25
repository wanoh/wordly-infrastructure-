import { CosmeticCategory, PreviewAsset } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { COSMETIC_SEEDS } from '../src/db/seeds/cosmetics.ts';

describe('cosmetic catalogue seed', () => {
  it('matches the schema and the database rules', () => {
    const skus = new Set<string>();
    for (const item of COSMETIC_SEEDS) {
      expect(skus.has(item.sku), item.sku).toBe(false);
      skus.add(item.sku);
      expect(item.sku).toMatch(/^[a-z0-9][a-z0-9._-]{1,63}$/u);
      expect(CosmeticCategory.safeParse(item.category).success, item.sku).toBe(true);
      expect(PreviewAsset.safeParse(item.previewAsset).success, item.sku).toBe(true);
      // Shop items have a price; others have none. Free items are standard.
      expect(item.sourceRule === 'shop', item.sku).toBe(
        item.priceGems !== null && item.priceGems !== undefined,
      );
      if (item.priceGems === 0n) expect(item.minTier ?? 'explorer').toBe('explorer');
    }
  });

  it('has free preset avatars and one item per category', () => {
    const free = COSMETIC_SEEDS.filter((i) => i.priceGems === 0n);
    expect(free.length).toBeGreaterThanOrEqual(4);
    expect(free.every((i) => i.category === 'avatar')).toBe(true);
    expect(new Set(COSMETIC_SEEDS.map((i) => i.category)).size).toBe(6);
  });
});
