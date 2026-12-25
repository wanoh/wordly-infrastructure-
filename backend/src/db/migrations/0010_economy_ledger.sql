CREATE TABLE "gem_accounts" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"purchased" bigint DEFAULT 0 NOT NULL,
	"earned" bigint DEFAULT 0 NOT NULL,
	"promo" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gem_accounts_purchased_check" CHECK ("gem_accounts"."purchased" >= 0),
	CONSTRAINT "gem_accounts_earned_check" CHECK ("gem_accounts"."earned" >= 0),
	CONSTRAINT "gem_accounts_promo_check" CHECK ("gem_accounts"."promo" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gem_ledger_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"transaction_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"bucket" text NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gem_ledger_entries_transaction_bucket_key" UNIQUE("transaction_id","bucket"),
	CONSTRAINT "gem_ledger_entries_bucket_check" CHECK (bucket in ('purchased', 'earned', 'promo')),
	CONSTRAINT "gem_ledger_entries_amount_check" CHECK ("gem_ledger_entries"."amount" <> 0)
);
--> statement-breakpoint
CREATE TABLE "gem_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"player_id" uuid NOT NULL,
	"type" text NOT NULL,
	"total" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"reference_type" text,
	"reference_id" text,
	"reverses_id" uuid,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gem_transactions_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "gem_transactions_id_player_key" UNIQUE("id","player_id"),
	CONSTRAINT "gem_transactions_type_check" CHECK (type in ('purchase_credit', 'reward_credit', 'promo_credit', 'spend', 'refund_reversal', 'admin_adjustment')),
	CONSTRAINT "gem_transactions_actor_type_check" CHECK (actor_type in ('system', 'admin', 'player')),
	CONSTRAINT "gem_transactions_actor_check" CHECK (("gem_transactions"."actor_type" = 'system') = ("gem_transactions"."actor_id" is null)),
	CONSTRAINT "gem_transactions_reference_check" CHECK (("gem_transactions"."reference_type" is null) = ("gem_transactions"."reference_id" is null)),
	CONSTRAINT "gem_transactions_key_check" CHECK (length("gem_transactions"."idempotency_key") between 1 and 200),
	CONSTRAINT "gem_transactions_total_check" CHECK (case
        when "gem_transactions"."type" in ('purchase_credit', 'reward_credit', 'promo_credit') then "gem_transactions"."total" > 0
        when "gem_transactions"."type" in ('spend', 'refund_reversal') then "gem_transactions"."total" < 0
        else "gem_transactions"."total" <> 0
      end),
	CONSTRAINT "gem_transactions_reverses_check" CHECK ("gem_transactions"."type" <> 'refund_reversal' or "gem_transactions"."reverses_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "gem_accounts" ADD CONSTRAINT "gem_accounts_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gem_ledger_entries" ADD CONSTRAINT "gem_ledger_entries_transaction_fk" FOREIGN KEY ("transaction_id","player_id") REFERENCES "public"."gem_transactions"("id","player_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gem_transactions" ADD CONSTRAINT "gem_transactions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gem_transactions" ADD CONSTRAINT "gem_transactions_reverses_id_gem_transactions_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."gem_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gem_ledger_entries_player_bucket_idx" ON "gem_ledger_entries" USING btree ("player_id","bucket");--> statement-breakpoint
CREATE INDEX "gem_transactions_player_created_idx" ON "gem_transactions" USING btree ("player_id","created_at");--> statement-breakpoint
CREATE INDEX "gem_transactions_reference_idx" ON "gem_transactions" USING btree ("reference_type","reference_id");
--> statement-breakpoint
-- Hand-written below (drizzle-kit does not model triggers). Backend PRD §4.4, L23.
-- The ledger is append-only: no UPDATE, DELETE or TRUNCATE, whoever asks.
CREATE FUNCTION gem_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'gem ledger is append-only: % on % refused', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER gem_transactions_immutable BEFORE UPDATE OR DELETE ON "gem_transactions"
  FOR EACH ROW EXECUTE FUNCTION gem_ledger_immutable();
--> statement-breakpoint
CREATE TRIGGER gem_transactions_no_truncate BEFORE TRUNCATE ON "gem_transactions"
  FOR EACH STATEMENT EXECUTE FUNCTION gem_ledger_immutable();
--> statement-breakpoint
CREATE TRIGGER gem_ledger_entries_immutable BEFORE UPDATE OR DELETE ON "gem_ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION gem_ledger_immutable();
--> statement-breakpoint
CREATE TRIGGER gem_ledger_entries_no_truncate BEFORE TRUNCATE ON "gem_ledger_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION gem_ledger_immutable();
--> statement-breakpoint
-- At commit: the player's balance projection equals the sum of their entries, per bucket.
CREATE FUNCTION gem_account_matches_ledger(p_player uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  acct record;
  sums record;
BEGIN
  SELECT purchased, earned, promo INTO acct FROM gem_accounts WHERE player_id = p_player;
  SELECT
    coalesce(sum(amount) FILTER (WHERE bucket = 'purchased'), 0) AS purchased,
    coalesce(sum(amount) FILTER (WHERE bucket = 'earned'), 0) AS earned,
    coalesce(sum(amount) FILTER (WHERE bucket = 'promo'), 0) AS promo
  INTO sums FROM gem_ledger_entries WHERE player_id = p_player;
  IF acct IS NULL THEN
    IF sums.purchased <> 0 OR sums.earned <> 0 OR sums.promo <> 0 THEN
      RAISE EXCEPTION 'gem ledger entries without a gem account' USING ERRCODE = 'check_violation';
    END IF;
    RETURN;
  END IF;
  IF acct.purchased <> sums.purchased OR acct.earned <> sums.earned OR acct.promo <> sums.promo THEN
    RAISE EXCEPTION 'gem account does not match its ledger entries' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;
--> statement-breakpoint
-- At commit: a posting has entries, and they add up to its total; the account matches.
CREATE FUNCTION gem_transaction_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry_sum bigint;
BEGIN
  SELECT sum(amount) INTO entry_sum FROM gem_ledger_entries WHERE transaction_id = NEW.id;
  IF entry_sum IS NULL OR entry_sum <> NEW.total THEN
    RAISE EXCEPTION 'gem transaction entries do not add up to its total' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM gem_account_matches_ledger(NEW.player_id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gem_transactions_balanced AFTER INSERT ON "gem_transactions"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gem_transaction_balanced();
--> statement-breakpoint
CREATE FUNCTION gem_account_checked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM gem_account_matches_ledger(NEW.player_id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gem_accounts_match_ledger AFTER INSERT OR UPDATE ON "gem_accounts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gem_account_checked();
--> statement-breakpoint
-- gem_accounts rows are kept (players are anonymised, never deleted: Backend PRD §14).
CREATE TRIGGER gem_accounts_no_delete BEFORE DELETE ON "gem_accounts"
  FOR EACH ROW EXECUTE FUNCTION gem_ledger_immutable();
--> statement-breakpoint
CREATE TRIGGER gem_accounts_no_truncate BEFORE TRUNCATE ON "gem_accounts"
  FOR EACH STATEMENT EXECUTE FUNCTION gem_ledger_immutable();
