ALTER TABLE "usage_logs" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "why" text;--> statement-breakpoint
ALTER TABLE "usage_logs" ADD COLUMN "rating" integer;--> statement-breakpoint
CREATE INDEX "usage_logs_request" ON "usage_logs" USING btree ("request_id");