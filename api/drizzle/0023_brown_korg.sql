CREATE TABLE "fallback_config" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" integer NOT NULL,
	"model" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "fallback_config_model" UNIQUE("provider_id","model")
);
--> statement-breakpoint
CREATE TABLE "model_catalog" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"model_id" text NOT NULL,
	"endpoint_scope" text DEFAULT '' NOT NULL,
	"display_name" text,
	"intelligence_rank" integer,
	"size_label" text,
	"speed_rank" integer,
	"rpm" integer,
	"rpd" integer,
	"tpm" integer,
	"tpd" integer,
	"monthly_token_budget" text DEFAULT '' NOT NULL,
	"context_window" integer,
	"supports_vision" boolean,
	"supports_tools" boolean,
	"modality" text DEFAULT 'text' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'derived' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "model_catalog_model" UNIQUE("platform","model_id","endpoint_scope")
);
--> statement-breakpoint
CREATE TABLE "model_monthly_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" integer NOT NULL,
	"model" text NOT NULL,
	"month" text NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "model_monthly_usage_key" UNIQUE("provider_id","model","month")
);
--> statement-breakpoint
CREATE TABLE "profile_models" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_id" integer NOT NULL,
	"provider_id" integer NOT NULL,
	"model" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "profile_models_model" UNIQUE("profile_id","provider_id","model")
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "provider_quota_state" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" integer NOT NULL,
	"account_id" integer NOT NULL,
	"pool_key" text NOT NULL,
	"limit_value" integer,
	"remaining" integer,
	"confidence" double precision DEFAULT 0 NOT NULL,
	"reset_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "provider_quota_state_pool" UNIQUE("provider_id","account_id","pool_key")
);
--> statement-breakpoint
CREATE TABLE "rate_limit_cooldowns" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" integer NOT NULL,
	"model" text NOT NULL,
	"account_id" integer NOT NULL,
	"expires_at" timestamp NOT NULL,
	"set_at" timestamp DEFAULT now() NOT NULL,
	"source" text DEFAULT 'heuristic' NOT NULL,
	CONSTRAINT "rate_limit_cooldowns_target" UNIQUE("provider_id","model","account_id")
);
--> statement-breakpoint
CREATE TABLE "rate_limit_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" integer NOT NULL,
	"model" text NOT NULL,
	"account_id" integer NOT NULL,
	"kind" text NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "server_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"level" text NOT NULL,
	"source" text,
	"provider_id" integer,
	"model" text,
	"event" text,
	"request_id" text,
	"message" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unified_group_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"group_id" integer NOT NULL,
	"provider_id" integer NOT NULL,
	"model" text NOT NULL,
	CONSTRAINT "unified_group_members_model" UNIQUE("group_id","provider_id","model")
);
--> statement-breakpoint
CREATE TABLE "unified_groups" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"display_name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "unified_groups_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "fallback_config" ADD CONSTRAINT "fallback_config_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_models" ADD CONSTRAINT "profile_models_profile_id_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_models" ADD CONSTRAINT "profile_models_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unified_group_members" ADD CONSTRAINT "unified_group_members_group_id_unified_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."unified_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unified_group_members" ADD CONSTRAINT "unified_group_members_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_limit_usage_lookup" ON "rate_limit_usage" USING btree ("provider_id","model","account_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "server_logs_created" ON "server_logs" USING btree ("created_at");
--> statement-breakpoint
-- Redesign phase 1: keep model_monthly_usage in step with usage_logs (the Postgres form of freellmapi's SQLite trigger), and fill it from what is already logged.
INSERT INTO "model_monthly_usage" ("provider_id", "model", "month", "tokens")
SELECT a."provider_id", u."upstream_model", to_char(u."ts", 'YYYY-MM'), sum(coalesce(u."tokens_in", 0) + coalesce(u."tokens_out", 0))
FROM "usage_logs" u JOIN "accounts" a ON a."id" = u."account_id"
WHERE u."upstream_model" IS NOT NULL
GROUP BY a."provider_id", u."upstream_model", to_char(u."ts", 'YYYY-MM')
ON CONFLICT ("provider_id", "model", "month") DO NOTHING;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION model_monthly_usage_add() RETURNS trigger AS $$
DECLARE pid integer;
BEGIN
  IF NEW."account_id" IS NULL OR NEW."upstream_model" IS NULL THEN RETURN NEW; END IF;
  SELECT "provider_id" INTO pid FROM "accounts" WHERE "id" = NEW."account_id";
  IF pid IS NULL THEN RETURN NEW; END IF;
  INSERT INTO "model_monthly_usage" ("provider_id", "model", "month", "tokens")
  VALUES (pid, NEW."upstream_model", to_char(NEW."ts", 'YYYY-MM'), coalesce(NEW."tokens_in", 0) + coalesce(NEW."tokens_out", 0))
  ON CONFLICT ("provider_id", "model", "month") DO UPDATE SET "tokens" = "model_monthly_usage"."tokens" + EXCLUDED."tokens";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER usage_logs_monthly AFTER INSERT ON "usage_logs" FOR EACH ROW EXECUTE FUNCTION model_monthly_usage_add();
