CREATE TABLE "cosmetic_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sku" text NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"preview_asset" text NOT NULL,
	"price_gems" bigint,
	"min_tier" text DEFAULT 'explorer' NOT NULL,
	"source_rule" text NOT NULL,
	"available_from" timestamp with time zone,
	"available_to" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cosmetic_items_sku_unique" UNIQUE("sku"),
	CONSTRAINT "cosmetic_items_id_category_key" UNIQUE("id","category"),
	CONSTRAINT "cosmetic_items_category_check" CHECK (category in ('avatar', 'profile_frame', 'tile_skin', 'keyboard_theme', 'badge', 'room_theme')),
	CONSTRAINT "cosmetic_items_min_tier_check" CHECK (min_tier in ('explorer', 'plus', 'champion')),
	CONSTRAINT "cosmetic_items_source_rule_check" CHECK (source_rule in ('shop', 'achievement', 'subscription')),
	CONSTRAINT "cosmetic_items_price_check" CHECK (("cosmetic_items"."source_rule" = 'shop') = ("cosmetic_items"."price_gems" is not null) and ("cosmetic_items"."price_gems" is null or "cosmetic_items"."price_gems" between 0 and 1000000)),
	CONSTRAINT "cosmetic_items_free_check" CHECK ("cosmetic_items"."price_gems" is distinct from 0 or "cosmetic_items"."min_tier" = 'explorer'),
	CONSTRAINT "cosmetic_items_window_check" CHECK ("cosmetic_items"."available_from" is null or "cosmetic_items"."available_to" is null or "cosmetic_items"."available_from" < "cosmetic_items"."available_to"),
	CONSTRAINT "cosmetic_items_sku_check" CHECK (sku ~ '^[a-z0-9][a-z0-9._-]{1,63}$')
);
--> statement-breakpoint
CREATE TABLE "equipped_items" (
	"player_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"item_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "equipped_items_player_id_slot_pk" PRIMARY KEY("player_id","slot")
);
--> statement-breakpoint
CREATE TABLE "player_inventory" (
	"player_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"source" text NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"transaction_id" uuid,
	CONSTRAINT "player_inventory_player_id_item_id_pk" PRIMARY KEY("player_id","item_id"),
	CONSTRAINT "player_inventory_transaction_id_unique" UNIQUE("transaction_id"),
	CONSTRAINT "player_inventory_source_check" CHECK (source in ('purchase', 'achievement', 'subscription', 'grant')),
	CONSTRAINT "player_inventory_purchase_check" CHECK (("player_inventory"."source" = 'purchase') = ("player_inventory"."transaction_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "equipped_items" ADD CONSTRAINT "equipped_items_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipped_items" ADD CONSTRAINT "equipped_items_item_slot_fk" FOREIGN KEY ("item_id","slot") REFERENCES "public"."cosmetic_items"("id","category") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_inventory" ADD CONSTRAINT "player_inventory_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_inventory" ADD CONSTRAINT "player_inventory_item_id_cosmetic_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."cosmetic_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_inventory" ADD CONSTRAINT "player_inventory_transaction_id_gem_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."gem_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "equipped_items_item_idx" ON "equipped_items" USING btree ("item_id");--> statement-breakpoint
ALTER TABLE "player_profiles" ADD CONSTRAINT "player_profiles_avatar_item_id_cosmetic_items_id_fk" FOREIGN KEY ("avatar_item_id") REFERENCES "public"."cosmetic_items"("id") ON DELETE no action ON UPDATE no action;