ALTER TABLE "account_models" ADD COLUMN "test_status" text;--> statement-breakpoint
ALTER TABLE "account_models" ADD COLUMN "tested_at" timestamp;--> statement-breakpoint
ALTER TABLE "account_models" ADD COLUMN "test_ms" integer;--> statement-breakpoint
ALTER TABLE "account_models" ADD COLUMN "test_error" text;--> statement-breakpoint
ALTER TABLE "account_models" ADD COLUMN "auto_disabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "auto_check" boolean DEFAULT false NOT NULL;