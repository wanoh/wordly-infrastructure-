CREATE TABLE "achievement_attestations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_achievement_id" uuid NOT NULL,
	"claim_id" "bytea" NOT NULL,
	"player_ref" "bytea" NOT NULL,
	"subject_address" "citext",
	"status" text DEFAULT 'queued' NOT NULL,
	"chain_tx_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "achievement_attestations_player_achievement_id_unique" UNIQUE("player_achievement_id"),
	CONSTRAINT "achievement_attestations_claim_id_unique" UNIQUE("claim_id"),
	CONSTRAINT "achievement_attestations_status_check" CHECK (status in ('queued', 'submitted', 'confirmed', 'failed', 'revoked', 'skipped')),
	CONSTRAINT "achievement_attestations_subject_format" CHECK ("achievement_attestations"."subject_address" IS NULL OR "achievement_attestations"."subject_address"::text ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "achievement_attestations_claim_id_length" CHECK (octet_length("achievement_attestations"."claim_id") = 32),
	CONSTRAINT "achievement_attestations_player_ref_length" CHECK (octet_length("achievement_attestations"."player_ref") = 32)
);
--> statement-breakpoint
CREATE TABLE "achievement_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"achievement_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"rule" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "achievement_rules_version_key" UNIQUE("achievement_id","version")
);
--> statement-breakpoint
CREATE TABLE "achievements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"icon" text NOT NULL,
	"onchain_eligible" boolean DEFAULT false NOT NULL,
	"onchain_id" "bytea" NOT NULL,
	"repeatable" boolean DEFAULT false NOT NULL,
	"period" text DEFAULT 'none' NOT NULL,
	"cosmetic_item_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "achievements_key_unique" UNIQUE("key"),
	CONSTRAINT "achievements_onchain_id_unique" UNIQUE("onchain_id"),
	CONSTRAINT "achievements_period_check" CHECK (period in ('none', 'season', 'month')),
	CONSTRAINT "achievements_key_format" CHECK ("achievements"."key" ~ '^[a-z0-9_]{1,64}$'),
	CONSTRAINT "achievements_onchain_id_length" CHECK (octet_length("achievements"."onchain_id") = 32)
);
--> statement-breakpoint
CREATE TABLE "player_achievements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"achievement_id" uuid NOT NULL,
	"period_key" bigint DEFAULT 0 NOT NULL,
	"awarded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "player_achievements_award_key" UNIQUE("player_id","achievement_id","period_key"),
	CONSTRAINT "player_achievements_period_key_check" CHECK ("player_achievements"."period_key" >= 0)
);
--> statement-breakpoint
ALTER TABLE "achievement_attestations" ADD CONSTRAINT "achievement_attestations_player_achievement_id_player_achievements_id_fk" FOREIGN KEY ("player_achievement_id") REFERENCES "public"."player_achievements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "achievement_attestations" ADD CONSTRAINT "achievement_attestations_chain_tx_id_chain_transactions_id_fk" FOREIGN KEY ("chain_tx_id") REFERENCES "public"."chain_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "achievement_rules" ADD CONSTRAINT "achievement_rules_achievement_id_achievements_id_fk" FOREIGN KEY ("achievement_id") REFERENCES "public"."achievements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_cosmetic_item_id_cosmetic_items_id_fk" FOREIGN KEY ("cosmetic_item_id") REFERENCES "public"."cosmetic_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_achievements" ADD CONSTRAINT "player_achievements_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_achievements" ADD CONSTRAINT "player_achievements_achievement_id_achievements_id_fk" FOREIGN KEY ("achievement_id") REFERENCES "public"."achievements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "achievement_attestations_status_idx" ON "achievement_attestations" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "player_achievements_player_idx" ON "player_achievements" USING btree ("player_id","awarded_at");