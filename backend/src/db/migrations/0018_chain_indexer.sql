CREATE TABLE "chain_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"stream" text NOT NULL,
	"address" "citext" NOT NULL,
	"block_number" bigint NOT NULL,
	"block_hash" "citext" NOT NULL,
	"tx_hash" "citext" NOT NULL,
	"log_index" integer NOT NULL,
	"event_name" text NOT NULL,
	"args" jsonb NOT NULL,
	"removed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_events_log_key" UNIQUE("chain_id","tx_hash","log_index"),
	CONSTRAINT "chain_events_tx_hash_format" CHECK ("chain_events"."tx_hash"::text ~ '^0x[0-9a-f]{64}$'),
	CONSTRAINT "chain_events_block_hash_format" CHECK ("chain_events"."block_hash"::text ~ '^0x[0-9a-f]{64}$'),
	CONSTRAINT "chain_events_address_format" CHECK ("chain_events"."address"::text ~ '^0x[0-9a-f]{40}$')
);
--> statement-breakpoint
CREATE TABLE "indexer_cursors" (
	"chain_id" integer NOT NULL,
	"stream" text NOT NULL,
	"last_block" bigint NOT NULL,
	"last_block_hash" "citext",
	"head_block" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "indexer_cursors_chain_id_stream_pk" PRIMARY KEY("chain_id","stream")
);
--> statement-breakpoint
CREATE INDEX "chain_events_stream_block_idx" ON "chain_events" USING btree ("chain_id","stream","block_number");--> statement-breakpoint
CREATE INDEX "chain_events_event_idx" ON "chain_events" USING btree ("chain_id","event_name","block_number");