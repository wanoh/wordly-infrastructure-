import type { Database } from '../../infra/db.ts';
import { cosmeticItems } from '../schema/index.ts';

type Seed = typeof cosmeticItems.$inferInsert;

/**
 * Starter catalogue (Implementation Plan M5-3; General PRD §10). Prices are placeholders
 * until the PO confirms them (DECISIONS_LOG M5-3). Preview sprites live in the apps under
 * `/cosmetics/`. Insert-only: re-seeding never overwrites an edited item.
 */
const preset = (sku: string, name: string, sort: number): Seed => ({
  sku,
  category: 'avatar',
  name,
  previewAsset: `/cosmetics/avatars/${sku.replace('avatar.', '')}.svg`,
  priceGems: 0n,
  minTier: 'explorer',
  sourceRule: 'shop',
  sort,
});

export const COSMETIC_SEEDS: Seed[] = [
  // Free presets (D-10): everyone owns them.
  preset('avatar.owl', 'Owl', 1),
  preset('avatar.fox', 'Fox', 2),
  preset('avatar.cat', 'Cat', 3),
  preset('avatar.turtle', 'Turtle', 4),
  {
    sku: 'avatar.astronaut',
    category: 'avatar',
    name: 'Astronaut',
    previewAsset: '/cosmetics/avatars/astronaut.svg',
    priceGems: 50n,
    minTier: 'explorer',
    sourceRule: 'shop',
    sort: 10,
  },
  {
    sku: 'frame.sunrise',
    category: 'profile_frame',
    name: 'Sunrise frame',
    previewAsset: '/cosmetics/frames/sunrise.svg',
    priceGems: 100n,
    minTier: 'explorer',
    sourceRule: 'shop',
  },
  {
    sku: 'tiles.ocean',
    category: 'tile_skin',
    name: 'Ocean tiles',
    previewAsset: '/cosmetics/tiles/ocean.svg',
    priceGems: 150n,
    minTier: 'explorer',
    sourceRule: 'shop',
  },
  {
    sku: 'keyboard.neon',
    category: 'keyboard_theme',
    name: 'Neon keyboard',
    description: 'Plus collection',
    previewAsset: '/cosmetics/keyboards/neon.svg',
    priceGems: 200n,
    minTier: 'plus',
    sourceRule: 'shop',
  },
  {
    sku: 'badge.first_win',
    category: 'badge',
    name: 'First win',
    description: 'Earned with your first daily win',
    previewAsset: '/cosmetics/badges/first-win.svg',
    priceGems: null,
    minTier: 'explorer',
    sourceRule: 'achievement',
  },
  {
    sku: 'room.galaxy',
    category: 'room_theme',
    name: 'Galaxy room',
    description: 'Included with Champion',
    previewAsset: '/cosmetics/rooms/galaxy.svg',
    priceGems: null,
    minTier: 'champion',
    sourceRule: 'subscription',
  },
];

/** Returns how many items were new. */
export async function seedCosmetics(db: Database): Promise<number> {
  const inserted = await db
    .insert(cosmeticItems)
    .values(COSMETIC_SEEDS)
    .onConflictDoNothing({ target: cosmeticItems.sku })
    .returning({ id: cosmeticItems.id });
  return inserted.length;
}
