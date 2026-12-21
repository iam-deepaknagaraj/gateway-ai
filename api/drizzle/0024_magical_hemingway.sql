CREATE TABLE "idempotency_claims" (
	"id" serial PRIMARY KEY NOT NULL,
	"key_hash" text NOT NULL,
	"fingerprint" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_claims_key_hash_unique" UNIQUE("key_hash")
);
