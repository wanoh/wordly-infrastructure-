CREATE TABLE "chain_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"purpose" text NOT NULL,
	"from_address" "citext" NOT NULL,
	"to_address" "citext" NOT NULL,
	"nonce" integer NOT NULL,
	"tx_hash" "citext" NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"gas_limit" numeric(78, 0) NOT NULL,
	"max_fee_per_gas" numeric(78, 0) NOT NULL,
	"max_priority_fee_per_gas" numeric(78, 0) NOT NULL,
	"max_cost_wei" numeric(78, 0) NOT NULL,
	"fee_wei" numeric(78, 0),
	"block_number" bigint,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_transactions_tx_key" UNIQUE("chain_id","tx_hash"),
	CONSTRAINT "chain_transactions_status_check" CHECK (status in ('pending', 'mined', 'confirmed', 'failed', 'replaced')),
	CONSTRAINT "chain_transactions_purpose_check" CHECK (purpose in ('attest_batch')),
	CONSTRAINT "chain_transactions_tx_hash_format" CHECK ("chain_transactions"."tx_hash"::text ~ '^0x[0-9a-f]{64}$'),
	CONSTRAINT "chain_transactions_nonce_check" CHECK ("chain_transactions"."nonce" >= 0)
);
--> statement-breakpoint
CREATE INDEX "chain_transactions_nonce_idx" ON "chain_transactions" USING btree ("chain_id","from_address","nonce");--> statement-breakpoint
CREATE INDEX "chain_transactions_open_idx" ON "chain_transactions" USING btree ("chain_id","status","created_at") WHERE "chain_transactions"."status" in ('pending', 'mined');--> statement-breakpoint
CREATE INDEX "chain_transactions_created_idx" ON "chain_transactions" USING btree ("chain_id","from_address","created_at");