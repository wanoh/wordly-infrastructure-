import type { Database } from '../../infra/db.ts';
import { gemProducts } from '../schema/index.ts';

/**
 * Gem packs (Backend PRD §4.5). Sizes and prices are placeholders until the PO confirms
 * them (DECISIONS_LOG M5-4); they are data, so changing them needs no deploy. Insert-only:
 * re-seeding never overwrites a pack that was edited since. Prices in US cents.
 */
export const GEM_PRODUCT_SEEDS: (typeof gemProducts.$inferInsert)[] = [
  { sku: 'gems_100', gems: 100n, bonusGems: 0n, priceMinor: 99, sort: 10 },
  { sku: 'gems_500', gems: 500n, bonusGems: 50n, priceMinor: 499, sort: 20 },
  { sku: 'gems_1000', gems: 1000n, bonusGems: 200n, priceMinor: 999, sort: 30 },
];

/** Returns how many packs were new. */
export async function seedGemProducts(db: Database): Promise<number> {
  const inserted = await db
    .insert(gemProducts)
    .values(GEM_PRODUCT_SEEDS)
    .onConflictDoNothing({ target: gemProducts.sku })
    .returning({ id: gemProducts.id });
  return inserted.length;
}
