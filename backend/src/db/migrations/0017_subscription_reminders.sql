ALTER TABLE "subscriptions" ADD COLUMN "reminder_period_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "reminded_at" timestamp with time zone;