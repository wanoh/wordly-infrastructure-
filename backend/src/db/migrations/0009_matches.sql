CREATE TABLE "match_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"match_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "match_players" (
	"match_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"attempts_used" integer DEFAULT 0 NOT NULL,
	"solved_at" timestamp with time zone,
	"rank" integer,
	CONSTRAINT "match_players_match_id_player_id_pk" PRIMARY KEY("match_id","player_id"),
	CONSTRAINT "match_players_session_id_unique" UNIQUE("session_id"),
	CONSTRAINT "match_players_status_check" CHECK (status in ('active', 'solved', 'failed', 'disconnected', 'forfeited')),
	CONSTRAINT "match_players_solved_check" CHECK (("match_players"."status" = 'solved') = ("match_players"."solved_at" is not null)),
	CONSTRAINT "match_players_rank_check" CHECK ("match_players"."rank" is null or "match_players"."rank" >= 1)
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"game_id" text NOT NULL,
	"answer_word_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"config" jsonb NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"result" jsonb,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "matches_status_check" CHECK (status in ('pending', 'active', 'completed', 'aborted')),
	CONSTRAINT "matches_seq_check" CHECK ("matches"."seq" >= 0),
	CONSTRAINT "matches_deadline_check" CHECK ("matches"."deadline_at" > "matches"."starts_at"),
	CONSTRAINT "matches_ended_check" CHECK (("matches"."status" in ('completed', 'aborted')) = ("matches"."ended_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "match_events" ADD CONSTRAINT "match_events_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_session_id_game_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."game_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_answer_word_id_words_id_fk" FOREIGN KEY ("answer_word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "match_events_seq_key" ON "match_events" USING btree ("match_id","seq");--> statement-breakpoint
CREATE INDEX "match_players_player_idx" ON "match_players" USING btree ("player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_room_running_key" ON "matches" USING btree ("room_id") WHERE "matches"."status" in ('pending', 'active');--> statement-breakpoint
CREATE INDEX "matches_room_idx" ON "matches" USING btree ("room_id","starts_at");--> statement-breakpoint
CREATE INDEX "matches_running_deadline_idx" ON "matches" USING btree ("deadline_at") WHERE "matches"."status" in ('pending', 'active');--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_match_check" CHECK (("game_sessions"."mode" = 'match') = ("game_sessions"."match_id" is not null));