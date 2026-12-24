ALTER TABLE "rooms" ADD COLUMN "seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_seq_check" CHECK ("rooms"."seq" >= 0);