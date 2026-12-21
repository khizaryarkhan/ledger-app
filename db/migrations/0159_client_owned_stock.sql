-- Customer-owned stock and re-lotting (docs/prd-toll-dyeing.md Phase 1; deliberately industry-neutral).
-- Additive only. owner_party_id NULL = our own stock, so every existing lot and every existing path is unchanged.
ALTER TABLE "inventory_lots" ADD COLUMN "owner_party_id" uuid;
--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD COLUMN "source_lot_no" varchar(64);
--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD COLUMN "package_count" integer;
--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD COLUMN "gross_qty" numeric(20,6);
--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD COLUMN "alt_qty" numeric(20,6);
--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD COLUMN "alt_uom" varchar(16);
--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD COLUMN "descriptor" varchar(128);
--> statement-breakpoint
CREATE INDEX "inventory_lots_owner_idx" ON "inventory_lots" ("org_id", "owner_party_id");
--> statement-breakpoint
CREATE TABLE "client_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "receipt_no" varchar(32),
  "party_id" uuid NOT NULL,
  "received_date" date NOT NULL,
  "client_ref" varchar(64),
  "location_id" uuid,
  "note" text,
  "status" varchar(12) DEFAULT 'Posted' NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "client_receipts_org_idx" ON "client_receipts" ("org_id", "party_id");
--> statement-breakpoint
CREATE TABLE "lot_relots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "relot_id" uuid NOT NULL,
  "relot_no" varchar(32),
  "from_lot_id" uuid NOT NULL,
  "to_lot_id" uuid NOT NULL,
  "qty" numeric(20,6) NOT NULL,
  "relot_date" date NOT NULL,
  "reason" varchar(64),
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "lot_relots_from_idx" ON "lot_relots" ("org_id", "from_lot_id");
--> statement-breakpoint
CREATE INDEX "lot_relots_to_idx" ON "lot_relots" ("org_id", "to_lot_id");
