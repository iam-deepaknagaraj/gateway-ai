ALTER TABLE "accounts" ADD COLUMN "monthly_token_budget" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "proxy_encrypted" text;--> statement-breakpoint
ALTER TABLE "gateway_keys" ADD COLUMN "system_prompt" text;