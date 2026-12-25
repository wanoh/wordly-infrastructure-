CREATE TABLE "reward_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"period_key" text NOT NULL,
	"transaction_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reward_claims_transaction_id_unique" UNIQUE("transaction_id"),
	CONSTRAINT "reward_claims_player_rule_period_key" UNIQUE("player_id","rule_id","period_key")
);
--> statement-breakpoint
CREATE TABLE "reward_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"gems" bigint NOT NULL,
	"bucket" text NOT NULL,
	"period" text NOT NULL,
	"cap_per_period" integer NOT NULL,
	"conditions" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reward_rules_key_unique" UNIQUE("key"),
	CONSTRAINT "reward_rules_gems_check" CHECK ("reward_rules"."gems" > 0 and "reward_rules"."gems" <= 1000000),
	CONSTRAINT "reward_rules_bucket_check" CHECK (bucket in ('earned', 'promo')),
	CONSTRAINT "reward_rules_period_check" CHECK (period in ('day', 'week', 'lifetime')),
	CONSTRAINT "reward_rules_cap_check" CHECK ("reward_rules"."cap_per_period" between 1 and 100),
	CONSTRAINT "reward_rules_key_check" CHECK (key ~ '^[a-z][a-z0-9_]{1,63}$')
);
--> statement-breakpoint
ALTER TABLE "reward_claims" ADD CONSTRAINT "reward_claims_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reward_claims" ADD CONSTRAINT "reward_claims_rule_id_reward_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."reward_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reward_claims" ADD CONSTRAINT "reward_claims_transaction_id_gem_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."gem_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reward_claims_player_rule_source_key" ON "reward_claims" USING btree ("player_id","rule_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "reward_claims_source_idx" ON "reward_claims" USING btree ("source_type","source_id");
--> statement-breakpoint
-- Hand-written: claims are append-only, like the ledger (function from migration 0010).
CREATE TRIGGER reward_claims_immutable BEFORE UPDATE OR DELETE ON "reward_claims"
  FOR EACH ROW EXECUTE FUNCTION gem_ledger_immutable();
--> statement-breakpoint
CREATE TRIGGER reward_claims_no_truncate BEFORE TRUNCATE ON "reward_claims"
  FOR EACH STATEMENT EXECUTE FUNCTION gem_ledger_immutable();
