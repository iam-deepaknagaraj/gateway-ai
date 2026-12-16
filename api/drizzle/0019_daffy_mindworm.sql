CREATE TABLE "failed_requests" (
	"log_id" integer PRIMARY KEY NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "conversation" text;