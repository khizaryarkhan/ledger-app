-- Customer deliveries (docs/prd-toll-dyeing.md Phase 5, slice 1; industry-neutral).
-- Goods a customer owns are handed back after processing. Tracked by quantity and lot number ONLY: a delivery posts no ledger
-- entry, no cost and no stock value, and is separate from Shipping (sales_shipments are untouched). Additive: two new tables.
--  * released_qty is the quantity of the customer's LOT this line frees (what went out plus the lot's share of process loss);
--    it reduces the lot's remaining quantity and, in the hold calculation, the quantity machine loads hold on that lot.
--  * placements records where the stock was taken from, so a void can put it back exactly.
CREATE TABLE "customer_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "delivery_no" varchar(32),
  "party_id" uuid NOT NULL,
  "delivery_date" date NOT NULL,
  "ref" varchar(64),
  "note" varchar(255),
  "status" varchar(8) DEFAULT 'Posted' NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "customer_deliveries_org_idx" ON "customer_deliveries" ("org_id", "party_id", "status");
--> statement-breakpoint
CREATE TABLE "customer_delivery_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "delivery_id" uuid NOT NULL REFERENCES "customer_deliveries"("id") ON DELETE CASCADE,
  "batch_id" uuid NOT NULL,
  "lot_id" uuid NOT NULL,
  "qty_out" numeric(20,6) NOT NULL,
  "released_qty" numeric(20,6) NOT NULL,
  "loss_qty" numeric(20,6) DEFAULT 0 NOT NULL,
  "placements" jsonb
);
--> statement-breakpoint
CREATE INDEX "customer_delivery_lines_delivery_idx" ON "customer_delivery_lines" ("delivery_id");
--> statement-breakpoint
CREATE INDEX "customer_delivery_lines_lot_idx" ON "customer_delivery_lines" ("org_id", "lot_id");
--> statement-breakpoint
CREATE INDEX "customer_delivery_lines_batch_idx" ON "customer_delivery_lines" ("org_id", "batch_id");
