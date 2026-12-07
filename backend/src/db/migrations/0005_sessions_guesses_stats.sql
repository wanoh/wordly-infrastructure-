CREATE TABLE "game_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"game_id" text NOT NULL,
	"mode" text NOT NULL,
	"language" text NOT NULL,
	"daily_challenge_id" uuid,
	"match_id" uuid,
	"answer_word_id" uuid NOT NULL,
	"word_length" integer NOT NULL,
	"max_attempts" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"attempts_used" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "game_sessions_mode_check" CHECK (mode in ('daily', 'practice', 'match')),
	CONSTRAINT "game_sessions_status_check" CHECK (status in ('active', 'won', 'lost', 'expired', 'abandoned')),
	CONSTRAINT "game_sessions_daily_challenge_check" CHECK (("game_sessions"."mode" = 'daily') = ("game_sessions"."daily_challenge_id" is not null)),
	CONSTRAINT "game_sessions_attempts_check" CHECK ("game_sessions"."attempts_used" between 0 and "game_sessions"."max_attempts"),
	CONSTRAINT "game_sessions_ended_check" CHECK (("game_sessions"."status" = 'active') = ("game_sessions"."ended_at" is null))
);
--> statement-breakpoint
CREATE TABLE "guesses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"guess" text NOT NULL,
	"feedback" text NOT NULL,
	"client_guess_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guesses_attempt_no_check" CHECK ("guesses"."attempt_no" >= 1),
	CONSTRAINT "guesses_guess_check" CHECK ("guesses"."guess" ~ '^[A-Z]+$'),
	CONSTRAINT "guesses_feedback_check" CHECK ("guesses"."feedback" ~ '^[CPA]+$' and length("guesses"."feedback") = length("guesses"."guess"))
);
--> statement-breakpoint
CREATE TABLE "player_stats" (
	"player_id" uuid NOT NULL,
	"game_id" text NOT NULL,
	"played" integer DEFAULT 0 NOT NULL,
	"won" integer DEFAULT 0 NOT NULL,
	"current_streak" integer DEFAULT 0 NOT NULL,
	"max_streak" integer DEFAULT 0 NOT NULL,
	"guess_distribution" integer[] NOT NULL,
	"last_daily_date" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_stats_player_id_game_id_pk" PRIMARY KEY("player_id","game_id")
);
--> statement-breakpoint
CREATE TABLE "usage_counters" (
	"player_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"period_key" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_counters_player_id_feature_key_period_key_pk" PRIMARY KEY("player_id","feature_key","period_key"),
	CONSTRAINT "usage_counters_count_check" CHECK ("usage_counters"."count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_daily_challenge_id_daily_challenges_id_fk" FOREIGN KEY ("daily_challenge_id") REFERENCES "public"."daily_challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sessions" ADD CONSTRAINT "game_sessions_answer_word_id_words_id_fk" FOREIGN KEY ("answer_word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guesses" ADD CONSTRAINT "guesses_session_id_game_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."game_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_stats" ADD CONSTRAINT "player_stats_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_stats" ADD CONSTRAINT "player_stats_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_sessions_daily_key" ON "game_sessions" USING btree ("player_id","daily_challenge_id") WHERE "game_sessions"."mode" = 'daily';--> statement-breakpoint
CREATE UNIQUE INDEX "game_sessions_practice_active_key" ON "game_sessions" USING btree ("player_id","game_id") WHERE "game_sessions"."mode" = 'practice' and "game_sessions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "game_sessions_player_active_idx" ON "game_sessions" USING btree ("player_id","game_id") WHERE "game_sessions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "game_sessions_player_game_idx" ON "game_sessions" USING btree ("player_id","game_id","mode");--> statement-breakpoint
CREATE UNIQUE INDEX "guesses_attempt_key" ON "guesses" USING btree ("session_id","attempt_no");--> statement-breakpoint
CREATE UNIQUE INDEX "guesses_client_guess_key" ON "guesses" USING btree ("session_id","client_guess_id");