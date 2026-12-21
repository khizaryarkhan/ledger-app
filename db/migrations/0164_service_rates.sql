-- Service rates (docs/prd-toll-dyeing.md Phase 5, slice 2; industry-neutral).
-- What a customer is charged for the work done on goods they own: a rate per unit of the quantity delivered (or received), against
-- a SERVICE item (never a stocked one), optionally for one customer and/or one kind of goods, with an optional minimum charge.
-- Additive: one new table, and one unique index that guarantees a delivery line can only ever be on ONE live invoice (the second of two
-- simultaneous invoices for the same delivery line fails at the database, and the invoice is removed).
CREATE TABLE "service_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "party_id" uuid,
  "goods_item_id" uuid,
  "service_item_id" uuid NOT NULL,
  "basis" varchar(8) DEFAULT 'qty_out' NOT NULL,
  "rate" numeric(18,6) NOT NULL,
  "min_charge" numeric(18,2),
  "status" varchar(8) DEFAULT 'Active' NOT NULL,
  "note" varchar(255),
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "service_rates_scope_unique" ON "service_rates" ("org_id", coalesce("party_id", '00000000-0000-0000-0000-000000000000'::uuid), coalesce("goods_item_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "status" = 'Active';
--> statement-breakpoint
CREATE UNIQUE INDEX "transaction_links_delivery_line_unique" ON "transaction_links" ("from_line_id") WHERE "relation" = 'delivery_invoice';
