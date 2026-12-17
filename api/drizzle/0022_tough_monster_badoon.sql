ALTER TABLE "routes" ADD COLUMN "max_tokens" integer;--> statement-breakpoint
ALTER TABLE "routes" ADD COLUMN "concise" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "ttft_ms" integer;