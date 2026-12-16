CREATE TABLE "model_limits" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_id" integer NOT NULL,
	"model" text NOT NULL,
	"cooldown_until" timestamp,
	"status" integer,
	"strikes" integer DEFAULT 0 NOT NULL,
	"tok_limit" integer,
	"tok_remaining" integer,
	"tok_reset_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "model_limits_account_model" UNIQUE("account_id","model")
);
--> statement-breakpoint
ALTER TABLE "model_limits" ADD CONSTRAINT "model_limits_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;