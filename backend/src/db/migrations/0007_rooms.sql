CREATE TABLE "room_members" (
	"room_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"role" text NOT NULL,
	"ready" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	CONSTRAINT "room_members_room_id_player_id_pk" PRIMARY KEY("room_id","player_id"),
	CONSTRAINT "room_members_role_check" CHECK (role in ('host', 'player')),
	CONSTRAINT "room_members_left_ready_check" CHECK ("room_members"."left_at" is null or not "room_members"."ready")
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" char(6) NOT NULL,
	"invite_token_hash" "bytea" NOT NULL,
	"host_player_id" uuid NOT NULL,
	"game_id" text NOT NULL,
	"capacity" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"theme_item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rooms_invite_token_hash_unique" UNIQUE("invite_token_hash"),
	CONSTRAINT "rooms_code_check" CHECK (code ~ '^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$'),
	CONSTRAINT "rooms_status_check" CHECK (status in ('open', 'in_match', 'closed', 'expired')),
	CONSTRAINT "rooms_capacity_check" CHECK ("rooms"."capacity" between 2 and 8),
	CONSTRAINT "rooms_invite_token_hash_check" CHECK (length("rooms"."invite_token_hash") = 32)
);
--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_host_player_id_players_id_fk" FOREIGN KEY ("host_player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_members_one_room_key" ON "room_members" USING btree ("player_id") WHERE "room_members"."left_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "room_members_one_host_key" ON "room_members" USING btree ("room_id") WHERE "room_members"."role" = 'host' and "room_members"."left_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "rooms_live_code_key" ON "rooms" USING btree ("code") WHERE status in ('open', 'in_match');--> statement-breakpoint
CREATE INDEX "rooms_open_expires_idx" ON "rooms" USING btree ("expires_at") WHERE "rooms"."status" = 'open';