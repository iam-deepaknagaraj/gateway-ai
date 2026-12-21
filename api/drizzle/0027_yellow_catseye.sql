CREATE TABLE "response_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL,
	"data" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "cached_tokens" integer;