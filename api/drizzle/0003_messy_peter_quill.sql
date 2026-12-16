CREATE TABLE "account_models" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_id" integer NOT NULL,
	"model" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"free" boolean,
	"is_new" boolean DEFAULT false NOT NULL,
	"first_seen" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "account_models_account_model" UNIQUE("account_id","model")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "auto_sync" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "models_synced_at" timestamp;--> statement-breakpoint
ALTER TABLE "account_models" ADD CONSTRAINT "account_models_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;