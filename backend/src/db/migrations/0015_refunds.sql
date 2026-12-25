CREATE TABLE "refund_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"gems_reversed" bigint DEFAULT 0 NOT NULL,
	"reversal_transaction_id" uuid,
	"method" text,
	"refund_tx_hash" "citext",
	"reason" text NOT NULL,
	"decision_note" text,
	"requested_by" text NOT NULL,
	"approved_by" text,
	"rejected_by" text,
	"executed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_records_refund_tx_hash_unique" UNIQUE("refund_tx_hash"),
	CONSTRAINT "refund_records_status" CHECK (status IN ('requested', 'approved', 'executed', 'rejected')),
	CONSTRAINT "refund_records_method" CHECK (method IS NULL OR method IN ('onchain', 'psp', 'none')),
	CONSTRAINT "refund_records_gems_non_negative" CHECK ("refund_records"."gems_reversed" >= 0),
	CONSTRAINT "refund_records_tx_hash_format" CHECK ("refund_records"."refund_tx_hash" IS NULL OR "refund_records"."refund_tx_hash"::text ~ '^0x[0-9a-f]{64}$'),
	CONSTRAINT "refund_records_two_people" CHECK ("refund_records"."approved_by" IS NULL OR "refund_records"."approved_by" <> "refund_records"."requested_by"),
	CONSTRAINT "refund_records_executed_complete" CHECK ("refund_records"."status" <> 'executed' OR ("refund_records"."method" IS NOT NULL AND "refund_records"."executed_at" IS NOT NULL
        AND ("refund_records"."method" <> 'onchain' OR "refund_records"."refund_tx_hash" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "refund_records" ADD CONSTRAINT "refund_records_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_records" ADD CONSTRAINT "refund_records_reversal_transaction_id_gem_transactions_id_fk" FOREIGN KEY ("reversal_transaction_id") REFERENCES "public"."gem_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_records_open_order_key" ON "refund_records" USING btree ("order_id") WHERE "refund_records"."status" <> 'rejected';--> statement-breakpoint
CREATE INDEX "refund_records_status_idx" ON "refund_records" USING btree ("status","created_at");