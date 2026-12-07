CREATE TABLE "moderation_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reporter_player_id" uuid NOT NULL,
	"target_player_id" uuid NOT NULL,
	"field" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"handled_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_reports_field_check" CHECK (field in ('nickname', 'bio', 'avatar')),
	CONSTRAINT "moderation_reports_reason_check" CHECK (reason in ('offensive', 'impersonation', 'spam', 'personal_info', 'other')),
	CONSTRAINT "moderation_reports_status_check" CHECK (status in ('open', 'actioned', 'dismissed')),
	CONSTRAINT "moderation_reports_not_self_check" CHECK ("moderation_reports"."reporter_player_id" <> "moderation_reports"."target_player_id")
);
--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_reporter_player_id_players_id_fk" FOREIGN KEY ("reporter_player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_target_player_id_players_id_fk" FOREIGN KEY ("target_player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_reports_open_key" ON "moderation_reports" USING btree ("reporter_player_id","target_player_id","field") WHERE "moderation_reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "moderation_reports_queue_idx" ON "moderation_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "moderation_reports_target_idx" ON "moderation_reports" USING btree ("target_player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "consents_active_version_key" ON "consents" USING btree ("player_id","kind","version") WHERE "consents"."revoked_at" is null;