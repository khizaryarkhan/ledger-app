-- Messages between a dyeing customer and the dye house, written on the customer's own page (customer window) or answered by our people.
-- One conversation per order; no order = about anything else. "answered_at" is set on a customer's message once somebody has dealt with it.
CREATE TABLE IF NOT EXISTS "customer_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "party_id" uuid NOT NULL REFERENCES "parties"("id") ON DELETE CASCADE,
  "order_id" uuid REFERENCES "dye_orders"("id") ON DELETE SET NULL,
  "from_customer" boolean NOT NULL,
  "author" varchar(80) NOT NULL,
  "user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "about_colour" boolean DEFAULT false NOT NULL,
  "body" varchar(2000) NOT NULL,
  "answered_at" timestamp,
  "answered_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_messages_party_idx" ON "customer_messages" ("org_id","party_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_messages_open_idx" ON "customer_messages" ("org_id") WHERE "from_customer" AND "answered_at" IS NULL;
