CREATE TABLE "daily_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" text NOT NULL,
	"language" text NOT NULL,
	"puzzle_date" date NOT NULL,
	"word_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"word_length" integer NOT NULL,
	"max_attempts" integer NOT NULL,
	"modes" text[] NOT NULL,
	"min_tier" text NOT NULL,
	"config" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "games_id_check" CHECK ("games"."id" ~ '^[a-z0-9_]{2,32}$'),
	CONSTRAINT "games_word_length_check" CHECK ("games"."word_length" between 3 and 10),
	CONSTRAINT "games_max_attempts_check" CHECK ("games"."max_attempts" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "word_lists" (
	"id" uuid PRIMARY KEY NOT NULL,
	"language" text NOT NULL,
	"kind" text NOT NULL,
	"word_length" integer NOT NULL,
	"version" text NOT NULL,
	"checksum" text NOT NULL,
	"license" text NOT NULL,
	"source" text NOT NULL,
	"word_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "word_lists_kind_check" CHECK (kind in ('answer', 'allowed')),
	CONSTRAINT "word_lists_checksum_check" CHECK ("word_lists"."checksum" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "word_lists_license_check" CHECK (length(trim("word_lists"."license")) > 0)
);
--> statement-breakpoint
CREATE TABLE "words" (
	"id" uuid PRIMARY KEY NOT NULL,
	"list_id" uuid NOT NULL,
	"word" text NOT NULL,
	CONSTRAINT "words_word_check" CHECK ("words"."word" ~ '^[A-Z]+$')
);
--> statement-breakpoint
ALTER TABLE "daily_challenges" ADD CONSTRAINT "daily_challenges_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_challenges" ADD CONSTRAINT "daily_challenges_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "words" ADD CONSTRAINT "words_list_id_word_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."word_lists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "daily_challenges_date_key" ON "daily_challenges" USING btree ("game_id","language","puzzle_date");--> statement-breakpoint
CREATE INDEX "daily_challenges_word_idx" ON "daily_challenges" USING btree ("game_id","language","word_id");--> statement-breakpoint
CREATE UNIQUE INDEX "word_lists_version_key" ON "word_lists" USING btree ("language","kind","word_length","version");--> statement-breakpoint
CREATE UNIQUE INDEX "words_list_word_key" ON "words" USING btree ("list_id","word");