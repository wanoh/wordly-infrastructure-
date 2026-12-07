CREATE TABLE "wallet_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"address" "citext" NOT NULL,
	"chain_id" integer NOT NULL,
	"purpose" text NOT NULL,
	"challenge" "bytea" NOT NULL,
	"link_id" uuid,
	"device_credential_hash" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"tx_hash" "citext",
	CONSTRAINT "wallet_challenges_challenge_unique" UNIQUE("challenge"),
	CONSTRAINT "wallet_challenges_tx_hash_unique" UNIQUE("tx_hash"),
	CONSTRAINT "wallet_challenges_address_check" CHECK ("wallet_challenges"."address"::text ~ '^0x[0-9a-f]{40}$'),
	CONSTRAINT "wallet_challenges_tx_hash_check" CHECK ("wallet_challenges"."tx_hash"::text ~ '^0x[0-9a-f]{64}$'),
	CONSTRAINT "wallet_challenges_purpose_check" CHECK (purpose in ('device_proof', 'link_wallet')),
	CONSTRAINT "wallet_challenges_challenge_length_check" CHECK (octet_length("wallet_challenges"."challenge") = 32)
);
