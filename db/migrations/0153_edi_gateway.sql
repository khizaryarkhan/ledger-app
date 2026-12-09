-- EDI gateway (SFTP / AS2 transport). ADDITIVE: three nullable-or-defaulted columns and one new table; nothing is back-filled, so every
-- existing partner stays "manual" and every existing message is untouched.
--   edi_partners.gateway_ref        the gateway's own name for the partner (null while delivery is manual)
--   edi_messages.claimed_at         set when a gateway takes an outbound file; a claim older than 10 minutes may be taken again
--   edi_messages.delivery_attempts  how many times a gateway has taken it (the claim stops offering it after 5)
--   edi_messages.delivery_error     the gateway's last failure, kept for the screen
--   edi_gateways                    one credential per organisation per gateway; only a SHA-256 of the secret is stored
ALTER TABLE "edi_partners" ADD COLUMN IF NOT EXISTS "gateway_ref" varchar(64);
--> statement-breakpoint
ALTER TABLE "edi_messages" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "edi_messages" ADD COLUMN IF NOT EXISTS "delivery_attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "edi_messages" ADD COLUMN IF NOT EXISTS "delivery_error" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "edi_gateways" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "name" varchar(80) NOT NULL,
  "token_hash" varchar(64) NOT NULL,
  "token_last4" varchar(4) NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "last_used_at" timestamp,
  "revoked_at" timestamp
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "edi_gateways_token_uq" ON "edi_gateways" ("token_hash");
