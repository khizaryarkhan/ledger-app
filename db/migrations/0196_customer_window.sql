-- A customer's private page (Customer Window). One link per customer; the link itself is only ever looked up by its SHA-256.
CREATE TABLE IF NOT EXISTS "customer_windows" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "party_id" uuid NOT NULL,
  "token_hash" varchar(64) NOT NULL,
  "token_enc" text NOT NULL,
  "expires_at" timestamp NOT NULL,
  "last_opened_at" timestamp,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_windows_token_unique" ON "customer_windows" ("token_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_windows_party_unique" ON "customer_windows" ("org_id","party_id");
--> statement-breakpoint
-- What the customer said about a lab dip on that page. It changes nothing until the lab records it on the dip.
CREATE TABLE IF NOT EXISTS "lab_dip_replies" (
  "dip_id" uuid PRIMARY KEY NOT NULL REFERENCES "lab_dips"("id") ON DELETE CASCADE,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "sample_id" uuid NOT NULL REFERENCES "dye_samples"("id") ON DELETE CASCADE,
  "decision" varchar(12) NOT NULL,
  "reason" varchar(20),
  "said_by" varchar(80) NOT NULL,
  "note" varchar(500),
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_dip_replies_sample_idx" ON "lab_dip_replies" ("org_id","sample_id");
