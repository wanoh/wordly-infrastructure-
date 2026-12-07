CREATE TABLE "plan_features" (
	"plan_version_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "plan_features_plan_version_id_feature_key_pk" PRIMARY KEY("plan_version_id","feature_key"),
	CONSTRAINT "plan_features_key_check" CHECK (feature_key in ('practice.daily_limit', 'rooms.create_daily_limit', 'stats.level', 'formats.allowed', 'history.days', 'cosmetics.collections', 'rooms.customization'))
);
--> statement-breakpoint
CREATE TABLE "plan_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"version" text NOT NULL,
	"price_minor" bigint,
	"currency" text,
	"period_days" integer,
	"active_from" timestamp with time zone NOT NULL,
	"active_to" timestamp with time zone,
	CONSTRAINT "plan_versions_price_check" CHECK ("plan_versions"."price_minor" is null or "plan_versions"."price_minor" > 0),
	CONSTRAINT "plan_versions_price_currency_check" CHECK (("plan_versions"."price_minor" is null) = ("plan_versions"."currency" is null)),
	CONSTRAINT "plan_versions_period_check" CHECK ("plan_versions"."period_days" is null or "plan_versions"."period_days" > 0),
	CONSTRAINT "plan_versions_window_check" CHECK ("plan_versions"."active_to" is null or "plan_versions"."active_to" > "plan_versions"."active_from")
);
--> statement-breakpoint
CREATE TABLE "subscription_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "subscription_plans_id_check" CHECK (id in ('explorer', 'plus', 'champion'))
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"status" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"grace_until" timestamp with time zone,
	"reminders_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_status_check" CHECK (status in ('pending', 'active', 'grace', 'expired', 'cancelled', 'refunded')),
	CONSTRAINT "subscriptions_period_check" CHECK ("subscriptions"."period_end" > "subscriptions"."period_start"),
	CONSTRAINT "subscriptions_grace_check" CHECK ("subscriptions"."grace_until" is null or "subscriptions"."grace_until" >= "subscriptions"."period_end")
);
--> statement-breakpoint
ALTER TABLE "plan_features" ADD CONSTRAINT "plan_features_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_versions" ADD CONSTRAINT "plan_versions_plan_id_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_version_id_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."plan_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_versions_version_key" ON "plan_versions" USING btree ("plan_id","version");--> statement-breakpoint
CREATE INDEX "plan_versions_active_idx" ON "plan_versions" USING btree ("plan_id","active_from");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_rank_key" ON "subscription_plans" USING btree ("rank");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_live_key" ON "subscriptions" USING btree ("player_id") WHERE "subscriptions"."status" in ('active', 'grace');