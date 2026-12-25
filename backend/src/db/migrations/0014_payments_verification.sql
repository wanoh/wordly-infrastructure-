CREATE TABLE "payment_scan_cursors" (
	"chain_id" integer PRIMARY KEY NOT NULL,
	"last_block" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unmatched_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"tx_hash" "citext" NOT NULL,
	"log_index" integer NOT NULL,
	"token_address" "citext" NOT NULL,
	"from_address" "citext" NOT NULL,
	"value_units" numeric(78, 0) NOT NULL,
	"block_number" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"candidate_order_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "unmatched_payments_transfer_key" UNIQUE("chain_id","tx_hash","log_index"),
	CONSTRAINT "unmatched_payments_reason" CHECK (reason IN ('no_order', 'ambiguous')),
	CONSTRAINT "unmatched_payments_status" CHECK (status IN ('open', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "used_payment_txs" (
	"chain_id" integer NOT NULL,
	"tx_hash" "citext" NOT NULL,
	"log_index" integer NOT NULL,
	"order_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "used_payment_txs_chain_id_tx_hash_log_index_pk" PRIMARY KEY("chain_id","tx_hash","log_index")
);
--> statement-breakpoint
ALTER TABLE "used_payment_txs" ADD CONSTRAINT "used_payment_txs_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "unmatched_payments_status_idx" ON "unmatched_payments" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "used_payment_txs_order_idx" ON "used_payment_txs" USING btree ("order_id");