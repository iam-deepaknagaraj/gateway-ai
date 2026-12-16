ALTER TABLE "account_models" ADD COLUMN "price_in" double precision;--> statement-breakpoint
ALTER TABLE "account_models" ADD COLUMN "price_out" double precision;--> statement-breakpoint
ALTER TABLE "account_models" ADD COLUMN "price_manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "monthly_budget_usd" double precision;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "rl_req_limit" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "rl_req_remaining" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "rl_tok_limit" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "rl_tok_remaining" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "rl_reset_at" timestamp;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "rl_updated_at" timestamp;--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "rpm" integer;--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "daily_tokens" integer;--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "daily_budget_usd" double precision;--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "allowed_models" text[];--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "last_used_at" timestamp;--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "cost" double precision;--> statement-breakpoint
CREATE INDEX "usage_logs_key_ts" ON "usage_logs" USING btree ("gateway_key_id","ts");