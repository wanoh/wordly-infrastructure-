import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';
import { gemTransactions } from './economy.ts';
import { PLAN_IDS } from './entitlements.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Mirror `COSMETIC_CATEGORIES` / `COSMETIC_SOURCE_RULES` / `INVENTORY_SOURCES` in
 * `@wordplay/schemas` (asserted in `test/db-schema.test.ts`).
 */
export const DB_COSMETIC_CATEGORIES = [
  'avatar',
  'profile_frame',
  'tile_skin',
  'keyboard_theme',
  'badge',
  'room_theme',
] as const;
export const DB_COSMETIC_SOURCE_RULES = ['shop', 'achievement', 'subscription'] as const;
export const DB_INVENTORY_SOURCES = ['purchase', 'achievement', 'subscription', 'grant'] as const;

/**
 * Catalogue (Backend PRD §4.7, General PRD §10). Shop items have a price (0 = a free preset
 * everyone owns); achievement and subscription items have none.
 */
export const cosmeticItems = pgTable(
  'cosmetic_items',
  {
    id: idColumn(),
    sku: text('sku').notNull().unique(),
    category: text('category', { enum: DB_COSMETIC_CATEGORIES }).notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    previewAsset: text('preview_asset').notNull(),
    priceGems: bigint('price_gems', { mode: 'bigint' }),
    minTier: text('min_tier', { enum: PLAN_IDS }).notNull().default('explorer'),
    sourceRule: text('source_rule', { enum: DB_COSMETIC_SOURCE_RULES }).notNull(),
    availableFrom: ts('available_from'),
    availableTo: ts('available_to'),
    active: boolean('active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // Equipped items point at (id, category) so an item only fits its own slot.
    unique('cosmetic_items_id_category_key').on(t.id, t.category),
    check(
      'cosmetic_items_category_check',
      sql.raw(`category in (${sqlList(DB_COSMETIC_CATEGORIES)})`),
    ),
    check('cosmetic_items_min_tier_check', sql.raw(`min_tier in (${sqlList(PLAN_IDS)})`)),
    check(
      'cosmetic_items_source_rule_check',
      sql.raw(`source_rule in (${sqlList(DB_COSMETIC_SOURCE_RULES)})`),
    ),
    check(
      'cosmetic_items_price_check',
      sql`(${t.sourceRule} = 'shop') = (${t.priceGems} is not null) and (${t.priceGems} is null or ${t.priceGems} between 0 and 1000000)`,
    ),
    // A free item is a standard-collection shop item (everyone owns it).
    check(
      'cosmetic_items_free_check',
      sql`${t.priceGems} is distinct from 0 or ${t.minTier} = 'explorer'`,
    ),
    check(
      'cosmetic_items_window_check',
      sql`${t.availableFrom} is null or ${t.availableTo} is null or ${t.availableFrom} < ${t.availableTo}`,
    ),
    check('cosmetic_items_sku_check', sql.raw(`sku ~ '^[a-z0-9][a-z0-9._-]{1,63}$'`)),
  ],
);

/** What a player owns (Backend PRD §4.7). A purchase points at its ledger posting. */
export const playerInventory = pgTable(
  'player_inventory',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    itemId: uuid('item_id')
      .notNull()
      .references(() => cosmeticItems.id),
    source: text('source', { enum: DB_INVENTORY_SOURCES }).notNull(),
    acquiredAt: ts('acquired_at').notNull().defaultNow(),
    transactionId: uuid('transaction_id')
      .unique()
      .references(() => gemTransactions.id),
  },
  (t) => [
    primaryKey({ columns: [t.playerId, t.itemId] }),
    check('player_inventory_source_check', sql.raw(`source in (${sqlList(DB_INVENTORY_SOURCES)})`)),
    check(
      'player_inventory_purchase_check',
      sql`(${t.source} = 'purchase') = (${t.transactionId} is not null)`,
    ),
  ],
);

/** One item per slot (= category). The avatar slot is mirrored in `player_profiles`. */
export const equippedItems = pgTable(
  'equipped_items',
  {
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    slot: text('slot', { enum: DB_COSMETIC_CATEGORIES }).notNull(),
    itemId: uuid('item_id').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.playerId, t.slot] }),
    foreignKey({
      name: 'equipped_items_item_slot_fk',
      columns: [t.itemId, t.slot],
      foreignColumns: [cosmeticItems.id, cosmeticItems.category],
    }),
    index('equipped_items_item_idx').on(t.itemId),
  ],
);
