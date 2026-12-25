import { z } from 'zod';
import { GemBalanceView } from './economy.js';
import { CosmeticCollection, PlanId } from './features.js';
import { DecimalString, IsoDateTime, Uuid } from './primitives.js';

// ---------------------------------------------------------------------------------------
// Cosmetics (General PRD §10, Backend PRD §4.7 / §5.5): cosmetic only, never pay-to-win.

/** Categories double as equip slots: one item per category. */
export const COSMETIC_CATEGORIES = [
  'avatar',
  'profile_frame',
  'tile_skin',
  'keyboard_theme',
  'badge',
  'room_theme',
] as const;
export const CosmeticCategory = z.enum(COSMETIC_CATEGORIES);
export type CosmeticCategory = z.output<typeof CosmeticCategory>;

/** How an item can be obtained. */
export const COSMETIC_SOURCE_RULES = ['shop', 'achievement', 'subscription'] as const;
export const CosmeticSourceRule = z.enum(COSMETIC_SOURCE_RULES);
export type CosmeticSourceRule = z.output<typeof CosmeticSourceRule>;

/** How a player got an item they own. */
export const INVENTORY_SOURCES = ['purchase', 'achievement', 'subscription', 'grant'] as const;
export const InventorySource = z.enum(INVENTORY_SOURCES);
export type InventorySource = z.output<typeof InventorySource>;

/** The collection a tier opens (`cosmetics.collections`): explorer → standard, … */
export const COLLECTION_OF_TIER = {
  explorer: 'standard',
  plus: 'plus',
  champion: 'premium',
} as const satisfies Record<PlanId, CosmeticCollection>;

/** An app-relative sprite path (`/cosmetics/…`) or an https URL; never user content (C7). */
export const PreviewAsset = z
  .string()
  .max(300)
  .regex(/^(\/cosmetics\/[a-z0-9][a-z0-9/_-]*\.(svg|webp|png)|https:\/\/\S+)$/u);

export const CosmeticItemView = z.object({
  id: Uuid,
  sku: z.string().min(1),
  category: CosmeticCategory,
  name: z.string().min(1),
  description: z.string(),
  previewAsset: PreviewAsset,
  /** Gems; `"0"` = free for everyone; null = not sold (achievement or subscription). */
  priceGems: DecimalString.nullable(),
  minTier: PlanId,
  collection: CosmeticCollection,
  sourceRule: CosmeticSourceRule,
  /** End of the sale window, when there is one. */
  availableUntil: IsoDateTime.nullable(),
  /** The player owns it (free items are owned by everyone). */
  owned: z.boolean(),
  /** The player may equip it now (owned, and entitled where that matters). */
  usable: z.boolean(),
  /** On sale now, not owned, and the player's tier allows it. */
  purchasable: z.boolean(),
  equipped: z.boolean(),
});
export type CosmeticItemView = z.output<typeof CosmeticItemView>;

/** `GET /v1/shop/cosmetics`: what is on sale now (and free presets). */
export const ShopCosmeticsResponse = z.object({ items: z.array(CosmeticItemView) });
export type ShopCosmeticsResponse = z.output<typeof ShopCosmeticsResponse>;

export const InventoryItemView = CosmeticItemView.extend({
  /** Absent for free items, which everyone owns without a record. */
  source: InventorySource.optional(),
  acquiredAt: IsoDateTime.optional(),
});
export type InventoryItemView = z.output<typeof InventoryItemView>;

export const EquippedSlotView = z.object({ slot: CosmeticCategory, itemId: Uuid });

/** `GET /v1/inventory` and the answer of `PUT /v1/inventory/equipped`. */
export const InventoryView = z.object({
  items: z.array(InventoryItemView),
  equipped: z.array(EquippedSlotView),
});
export type InventoryView = z.output<typeof InventoryView>;

/** `PUT /v1/inventory/equipped`: put an item in its slot, or empty the slot (null). */
export const EquipRequest = z.strictObject({
  slot: CosmeticCategory,
  itemId: Uuid.nullable(),
});
export type EquipRequest = z.output<typeof EquipRequest>;

/** `POST /v1/shop/cosmetics/:itemId/buy`: gems spent and the item granted, atomically. */
export const BuyCosmeticResponse = z.object({
  item: InventoryItemView,
  balance: GemBalanceView,
});
export type BuyCosmeticResponse = z.output<typeof BuyCosmeticResponse>;
