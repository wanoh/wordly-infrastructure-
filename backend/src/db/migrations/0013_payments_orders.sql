CREATE TABLE "gem_products" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sku" text NOT NULL,
	"gems" bigint NOT NULL,
	"bonus_gems" bigint DEFAULT 0 NOT NULL,
	"price_minor" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gem_products_sku_unique" UNIQUE("sku"),
	CONSTRAINT "gem_products_gems_positive" CHECK ("gem_products"."gems" > 0 AND "gem_products"."bonus_gems" >= 0),
	CONSTRAINT "gem_products_price_positive" CHECK ("gem_products"."price_minor" > 0),
	CONSTRAINT "gem_products_currency_usd" CHECK ("gem_products"."currency" = 'USD')
);
--> statement-breakpoint
CREATE TABLE "purchase_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"type" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"product_ref" uuid NOT NULL,
	"price_minor" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"gems" bigint,
	"channel" text NOT NULL,
	"rail" text NOT NULL,
	"chain_id" integer,
	"token_address" "citext",
	"token_symbol" text,
	"token_decimals" integer,
	"amount_units" numeric(78, 0),
	"treasury_address" "citext",
	"payer_address" "citext",
	"status" text DEFAULT 'created' NOT NULL,
	"tx_hash" "citext",
	"psp_ref" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"fulfilled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_tx_hash_unique" UNIQUE("tx_hash"),
	CONSTRAINT "purchase_orders_psp_ref_unique" UNIQUE("psp_ref"),
	CONSTRAINT "purchase_orders_player_idempotency_key" UNIQUE("player_id","idempotency_key"),
	CONSTRAINT "purchase_orders_kind" CHECK (kind IN ('gem_pack', 'subscription')),
	CONSTRAINT "purchase_orders_status" CHECK (status IN ('created', 'submitted', 'confirming', 'paid', 'fulfilled', 'failed', 'expired', 'review', 'refunded')),
	CONSTRAINT "purchase_orders_channel" CHECK (channel IN ('minipay', 'web')),
	CONSTRAINT "purchase_orders_rail" CHECK (rail IN ('erc20', 'psp')),
	CONSTRAINT "purchase_orders_price_positive" CHECK ("purchase_orders"."price_minor" > 0),
	CONSTRAINT "purchase_orders_currency_usd" CHECK ("purchase_orders"."currency" = 'USD'),
	CONSTRAINT "purchase_orders_gem_pack_gems" CHECK (("purchase_orders"."kind" = 'gem_pack') = ("purchase_orders"."gems" IS NOT NULL AND "purchase_orders"."gems" > 0)),
	CONSTRAINT "purchase_orders_erc20_quote" CHECK ("purchase_orders"."rail" <> 'erc20' OR ("purchase_orders"."chain_id" IS NOT NULL AND "purchase_orders"."token_address" IS NOT NULL
        AND "purchase_orders"."token_symbol" IS NOT NULL AND "purchase_orders"."token_decimals" >= 2
        AND "purchase_orders"."amount_units" > 0 AND "purchase_orders"."treasury_address" IS NOT NULL
        AND "purchase_orders"."payer_address" IS NOT NULL)),
	CONSTRAINT "purchase_orders_address_format" CHECK (("purchase_orders"."token_address" IS NULL OR "purchase_orders"."token_address"::text ~ '^0x[0-9a-f]{40}$')
        AND ("purchase_orders"."treasury_address" IS NULL OR "purchase_orders"."treasury_address"::text ~ '^0x[0-9a-f]{40}$')
        AND ("purchase_orders"."payer_address" IS NULL OR "purchase_orders"."payer_address"::text ~ '^0x[0-9a-f]{40}$')),
	CONSTRAINT "purchase_orders_tx_hash_format" CHECK ("purchase_orders"."tx_hash" IS NULL OR "purchase_orders"."tx_hash"::text ~ '^0x[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "purchase_events" ADD CONSTRAINT "purchase_events_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_events_order_idx" ON "purchase_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_player_created_idx" ON "purchase_orders" USING btree ("player_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_status_expires_idx" ON "purchase_orders" USING btree ("status","expires_at");