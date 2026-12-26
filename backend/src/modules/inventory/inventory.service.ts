import {
  COLLECTION_OF_TIER,
  toDecimalString,
  type BuyCosmeticResponse,
  type CosmeticCategory,
  type CosmeticCollection,
  type CosmeticItemView,
  type GemBalanceView,
  type InventoryItemView,
  type InventorySource,
  type InventoryView,
} from '@wordplay/schemas';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  cosmeticItems,
  equippedItems,
  playerInventory,
  playerProfiles,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import type { LedgerService } from '../economy/ledger.service.ts';
import { totalOf, type GemBalance } from '../economy/ledger-rules.ts';
import type { Entitlements } from '../subscriptions/entitlements.service.ts';

/**
 * Cosmetics, ownership and equip (General PRD §10, Backend PRD §4.7 / §5.5).
 *
 * - Free shop items (price 0) are owned by everyone, without a record.
 * - Items bought with gems, earned or granted are permanent.
 * - Subscription items are usable only while the player's pass opens their collection
 *   (`cosmetics.collections`, answered by the entitlements service); a job unequips them
 *   when it lapses.
 * - Buying needs the item's collection, so nobody buys what they could not equip.
 */

type ItemRow = typeof cosmeticItems.$inferSelect;
type Db = Database | Transaction;

export interface InventoryServiceOptions {
  db: Database;
  ledger: Pick<LedgerService, 'lock' | 'spend' | 'balance'>;
  entitlements: Pick<Entitlements, 'feature'>;
  now?: () => Date;
}

export const toBalanceView = (b: GemBalance): GemBalanceView => ({
  purchased: toDecimalString(b.purchased),
  earned: toDecimalString(b.earned),
  promo: toDecimalString(b.promo),
  total: toDecimalString(totalOf(b)),
});

const isFree = (item: ItemRow) => item.sourceRule === 'shop' && item.priceGems === 0n;
const collectionOf = (item: ItemRow): CosmeticCollection => COLLECTION_OF_TIER[item.minTier];

interface Owned {
  source: InventorySource;
  acquiredAt: Date;
}

/** What the views need about one player: ownership, equipped slots, entitled collections. */
interface Ctx {
  owned: Map<string, Owned>;
  equipped: Map<CosmeticCategory, string>;
  collections: ReadonlySet<CosmeticCollection>;
}

export class InventoryService {
  readonly #db: Database;
  readonly #ledger: InventoryServiceOptions['ledger'];
  readonly #entitlements: InventoryServiceOptions['entitlements'];
  readonly #now: () => Date;

  constructor(options: InventoryServiceOptions) {
    this.#db = options.db;
    this.#ledger = options.ledger;
    this.#entitlements = options.entitlements;
    this.#now = options.now ?? (() => new Date());
  }

  /** `GET /v1/economy/balance`. */
  async balance(playerId: string): Promise<GemBalanceView> {
    return toBalanceView(await this.#ledger.balance(playerId));
  }

  /** `GET /v1/shop/cosmetics`: shop items on sale now, free presets first. */
  async shop(playerId: string): Promise<CosmeticItemView[]> {
    const now = this.#now();
    const items = await this.#db
      .select()
      .from(cosmeticItems)
      .where(
        and(
          eq(cosmeticItems.sourceRule, 'shop'),
          eq(cosmeticItems.active, true),
          sql`(${cosmeticItems.availableFrom} is null or ${cosmeticItems.availableFrom} <= ${now})`,
          sql`(${cosmeticItems.availableTo} is null or ${cosmeticItems.availableTo} > ${now})`,
        ),
      )
      .orderBy(asc(cosmeticItems.category), asc(cosmeticItems.sort), asc(cosmeticItems.sku));
    const ctx = await this.#context(this.#db, playerId);
    return items.map((item) => this.#view(item, ctx));
  }

  /** `GET /v1/inventory`: owned items (free presets included) and what is equipped. */
  async inventory(
    playerId: string,
    db: Db = this.#db,
    collections?: ReadonlySet<CosmeticCollection>,
  ): Promise<InventoryView> {
    const ctx = await this.#context(db, playerId, collections);
    const ownedIds = [...ctx.owned.keys()];
    const items = await db
      .select()
      .from(cosmeticItems)
      .where(
        sql`(${cosmeticItems.sourceRule} = 'shop' and ${cosmeticItems.priceGems} = 0 and ${cosmeticItems.active})
            or ${ownedIds.length > 0 ? inArray(cosmeticItems.id, ownedIds) : sql`false`}`,
      )
      .orderBy(asc(cosmeticItems.category), asc(cosmeticItems.sort), asc(cosmeticItems.sku));
    return {
      items: items.map((item) => this.#inventoryView(item, ctx)),
      equipped: [...ctx.equipped.entries()].map(([slot, itemId]) => ({ slot, itemId })),
    };
  }

  /**
   * The collections the player's pass opens, read before a transaction starts: the
   * entitlements service may need its own connection, and a transaction that waits for one
   * while others wait for it would starve the pool.
   */
  async collectionsOf(playerId: string): Promise<ReadonlySet<CosmeticCollection>> {
    return this.#collections(playerId);
  }

  /**
   * Buys a shop item with gems: spend and grant in one transaction (the caller's; the route
   * runs it under the request's idempotency key). Refusals happen before anything is
   * written. The account lock serialises concurrent buys of one player.
   */
  async buy(
    tx: Transaction,
    playerId: string,
    itemId: string,
    idempotencyKey: string,
    collections: ReadonlySet<CosmeticCollection>,
  ): Promise<BuyCosmeticResponse> {
    const item = await this.#onSale(tx, itemId);
    if (isFree(item)) throw new AppError('CONFLICT', 'This item is free and already yours');
    if (!collections.has(collectionOf(item))) {
      throw new AppError('ENTITLEMENT_REQUIRED', 'This item needs a higher pass', {
        details: { feature: 'cosmetics.collections', minTier: item.minTier },
      });
    }
    await this.#ledger.lock(playerId, tx);
    const [already] = await tx
      .select({ itemId: playerInventory.itemId })
      .from(playerInventory)
      .where(and(eq(playerInventory.playerId, playerId), eq(playerInventory.itemId, itemId)));
    if (already !== undefined) throw new AppError('CONFLICT', 'You already own this item');
    const spent = await this.#ledger.spend(
      {
        playerId,
        amount: item.priceGems ?? 0n,
        idempotencyKey: `cosmetic:${playerId}:${idempotencyKey}`,
        ref: { type: 'cosmetic_item', id: item.id },
        actor: { type: 'player', id: playerId },
      },
      tx,
    );
    const [row] = await tx
      .insert(playerInventory)
      .values({ playerId, itemId, source: 'purchase', transactionId: spent.posting.id })
      .returning();
    if (row === undefined) throw new Error('inventory insert returned nothing');
    const ctx = await this.#context(tx, playerId, collections);
    return { item: this.#inventoryView(item, ctx), balance: toBalanceView(spent.balance) };
  }

  /**
   * `PUT /v1/inventory/equipped`: puts an owned, usable item in its slot, or empties the
   * slot. The avatar slot also sets `player_profiles.avatar_item_id`.
   */
  async equip(
    playerId: string,
    slot: CosmeticCategory,
    itemId: string | null,
    tx?: Transaction,
  ): Promise<InventoryView> {
    const collections = await this.#collections(playerId);
    const run = async (t: Transaction) => {
      await this.#equip(t, playerId, slot, itemId, collections);
      return this.inventory(playerId, t, collections);
    };
    return tx === undefined ? this.#db.transaction(run) : run(tx);
  }

  /**
   * Hourly job: unequips subscription items whose collection the player's pass no longer
   * opens (Backend PRD §11 "unequip subscription-sourced cosmetics at expiry"). The items
   * stay owned and come back into use with the next pass.
   */
  async unequipLapsed(limit = 500): Promise<number> {
    const candidates = await this.#db
      .select({
        playerId: equippedItems.playerId,
        slot: equippedItems.slot,
        minTier: cosmeticItems.minTier,
      })
      .from(equippedItems)
      .innerJoin(
        playerInventory,
        and(
          eq(playerInventory.playerId, equippedItems.playerId),
          eq(playerInventory.itemId, equippedItems.itemId),
        ),
      )
      .innerJoin(cosmeticItems, eq(cosmeticItems.id, equippedItems.itemId))
      .where(eq(playerInventory.source, 'subscription'))
      .orderBy(asc(equippedItems.playerId))
      .limit(limit);
    let removed = 0;
    const byPlayer = new Map<string, typeof candidates>();
    for (const c of candidates) byPlayer.set(c.playerId, [...(byPlayer.get(c.playerId) ?? []), c]);
    for (const [playerId, rows] of byPlayer) {
      const collections = await this.#collections(playerId);
      const lapsed = rows.filter((r) => !collections.has(COLLECTION_OF_TIER[r.minTier]));
      if (lapsed.length === 0) continue;
      await this.#db.transaction(async (tx) => {
        for (const r of lapsed) {
          await this.#clear(tx, playerId, r.slot);
          removed++;
        }
      });
    }
    return removed;
  }

  // ---------------------------------------------------------------------------------------

  async #equip(
    tx: Transaction,
    playerId: string,
    slot: CosmeticCategory,
    itemId: string | null,
    collections: ReadonlySet<CosmeticCollection>,
  ) {
    if (itemId === null) {
      await this.#clear(tx, playerId, slot);
      return;
    }
    const [item] = await tx.select().from(cosmeticItems).where(eq(cosmeticItems.id, itemId));
    if (item === undefined) throw new AppError('ITEM_NOT_OWNED', 'You do not own that item');
    if (item.category !== slot) {
      throw new AppError('VALIDATION_FAILED', `That item does not fit the ${slot} slot`);
    }
    const ctx = await this.#context(tx, playerId, collections);
    const view = this.#view(item, ctx);
    if (!view.owned) throw new AppError('ITEM_NOT_OWNED', 'You do not own that item');
    if (!view.usable) {
      throw new AppError('ENTITLEMENT_REQUIRED', 'This item needs an active pass', {
        details: { feature: 'cosmetics.collections', minTier: item.minTier },
      });
    }
    const now = this.#now();
    await tx
      .insert(equippedItems)
      .values({ playerId, slot, itemId, updatedAt: now })
      .onConflictDoUpdate({
        target: [equippedItems.playerId, equippedItems.slot],
        set: { itemId, updatedAt: now },
      });
    if (slot === 'avatar') {
      await tx
        .update(playerProfiles)
        .set({ avatarItemId: itemId, updatedAt: now })
        .where(eq(playerProfiles.playerId, playerId));
    }
  }

  async #clear(tx: Transaction, playerId: string, slot: CosmeticCategory) {
    await tx
      .delete(equippedItems)
      .where(and(eq(equippedItems.playerId, playerId), eq(equippedItems.slot, slot)));
    if (slot === 'avatar') {
      await tx
        .update(playerProfiles)
        .set({ avatarItemId: null, updatedAt: this.#now() })
        .where(eq(playerProfiles.playerId, playerId));
    }
  }

  async #onSale(db: Db, itemId: string): Promise<ItemRow> {
    const now = this.#now();
    const [item] = await db.select().from(cosmeticItems).where(eq(cosmeticItems.id, itemId));
    const onSale =
      item?.sourceRule === 'shop' &&
      item.active &&
      (item.availableFrom === null || item.availableFrom <= now) &&
      (item.availableTo === null || item.availableTo > now);
    if (!onSale) throw new AppError('NOT_FOUND', 'That item is not on sale');
    return item;
  }

  async #collections(playerId: string): Promise<ReadonlySet<CosmeticCollection>> {
    return new Set(await this.#entitlements.feature(playerId, 'cosmetics.collections'));
  }

  async #context(
    db: Db,
    playerId: string,
    collections?: ReadonlySet<CosmeticCollection>,
  ): Promise<Ctx> {
    const [owned, equipped, entitled] = await Promise.all([
      db
        .select({
          itemId: playerInventory.itemId,
          source: playerInventory.source,
          acquiredAt: playerInventory.acquiredAt,
        })
        .from(playerInventory)
        .where(eq(playerInventory.playerId, playerId)),
      db
        .select({ slot: equippedItems.slot, itemId: equippedItems.itemId })
        .from(equippedItems)
        .where(eq(equippedItems.playerId, playerId))
        .orderBy(asc(equippedItems.slot)),
      collections ?? this.#collections(playerId),
    ]);
    return {
      owned: new Map<string, Owned>(owned.map((o) => [o.itemId, o])),
      equipped: new Map<CosmeticCategory, string>(equipped.map((e) => [e.slot, e.itemId])),
      collections: entitled,
    };
  }

  #view(item: ItemRow, ctx: Ctx): CosmeticItemView {
    const now = this.#now();
    const record = ctx.owned.get(item.id);
    const owned = record !== undefined || isFree(item);
    const entitled = ctx.collections.has(collectionOf(item));
    // Bought, earned and granted items are permanent; subscription items need the pass.
    const usable = owned && (record?.source === 'subscription' ? entitled : true);
    const onSale =
      item.sourceRule === 'shop' &&
      item.active &&
      (item.availableFrom === null || item.availableFrom <= now) &&
      (item.availableTo === null || item.availableTo > now);
    return {
      id: item.id,
      sku: item.sku,
      category: item.category,
      name: item.name,
      description: item.description,
      previewAsset: item.previewAsset,
      priceGems: item.priceGems === null ? null : toDecimalString(item.priceGems),
      minTier: item.minTier,
      collection: collectionOf(item),
      sourceRule: item.sourceRule,
      availableUntil: item.availableTo?.toISOString() ?? null,
      owned,
      usable,
      purchasable: onSale && !owned && entitled && (item.priceGems ?? 0n) > 0n,
      equipped: ctx.equipped.get(item.category) === item.id,
    };
  }

  #inventoryView(item: ItemRow, ctx: Ctx): InventoryItemView {
    const record = ctx.owned.get(item.id);
    return {
      ...this.#view(item, ctx),
      ...(record !== undefined && {
        source: record.source,
        acquiredAt: record.acquiredAt.toISOString(),
      }),
    };
  }
}
