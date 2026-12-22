ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "gate_pass_key" varchar(64);
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "gate_pass_date" date;
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "received_time" varchar(5);
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "expected_date" date;
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "vehicle" varchar(40);
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "driver" varchar(80);
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "photo_url" text;
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "photo_name" varchar(255);
--> statement-breakpoint
ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "photo_type" varchar(128);
--> statement-breakpoint
UPDATE "client_receipts" AS c SET "gate_pass_key" = k."key"
FROM (
  SELECT "id", upper(regexp_replace("client_ref", '[[:space:]]+', '', 'g')) AS "key",
    row_number() OVER (PARTITION BY "org_id", "party_id", upper(regexp_replace("client_ref", '[[:space:]]+', '', 'g')) ORDER BY "created_at", "id") AS "n"
  FROM "client_receipts" WHERE "status" <> 'Void' AND "client_ref" IS NOT NULL
) AS k
WHERE c."id" = k."id" AND k."n" = 1 AND k."key" <> '' AND c."gate_pass_key" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_receipts_gate_pass_unique" ON "client_receipts" ("org_id", "party_id", "gate_pass_key") WHERE "gate_pass_key" IS NOT NULL AND "status" <> 'Void';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shades" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "party_id" uuid NOT NULL,
  "name" varchar(80) NOT NULL,
  "name_key" varchar(80) NOT NULL,
  "depth" varchar(8) NOT NULL,
  "pantone_code" varchar(7),
  "pantone_suffix" varchar(3),
  "match_against" varchar(12),
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shades_party_name_unique" ON "shades" ("org_id", "party_id", "name_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dye_lots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "party_id" uuid NOT NULL,
  "shade_id" uuid NOT NULL REFERENCES "shades"("id"),
  "dye_lot_no" varchar(40) NOT NULL,
  "no_key" varchar(40) NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dye_lots_no_unique" ON "dye_lots" ("org_id", "no_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lot_receiving" (
  "lot_id" uuid PRIMARY KEY NOT NULL REFERENCES "inventory_lots"("id") ON DELETE cascade,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "receipt_id" uuid,
  "shade_id" uuid REFERENCES "shades"("id"),
  "dye_lot_id" uuid REFERENCES "dye_lots"("id") ON DELETE set null,
  "process" varchar(16),
  "finishes" text[],
  "pdo_no" varchar(64),
  "style_no" varchar(64),
  "exporter_ref" varchar(64),
  "req_gsm" numeric(10,2),
  "req_width" numeric(10,3),
  "req_width_form" varchar(4),
  "grey_gsm" numeric(10,2),
  "grey_width" numeric(10,3),
  "grey_width_form" varchar(4),
  "rolls_gate" integer,
  "weight_gate" numeric(20,6),
  "method" varchar(6),
  "rolls_received" integer,
  "weight_received" numeric(20,6),
  "diff_reason" varchar(16),
  "diff_note" varchar(255)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lot_receiving_dye_lot_idx" ON "lot_receiving" ("org_id", "dye_lot_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lot_weight_corrections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "lot_id" uuid NOT NULL REFERENCES "inventory_lots"("id") ON DELETE cascade,
  "old_weight" numeric(20,6) NOT NULL,
  "new_weight" numeric(20,6) NOT NULL,
  "reason" varchar(255) NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lot_weight_corrections_lot_idx" ON "lot_weight_corrections" ("org_id", "lot_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "receiving_settings" (
  "org_id" uuid PRIMARY KEY NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "weight_limit_pct" numeric(6,2) DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "process_limits" (
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "process" varchar(16) NOT NULL,
  "loss_pct" numeric(6,2) NOT NULL,
  "max_shorten_pct" numeric(6,2) NOT NULL,
  "max_lengthen_pct" numeric(6,2) NOT NULL,
  PRIMARY KEY ("org_id", "process")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exporter_receiving_settings" (
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "party_id" uuid NOT NULL,
  "wastage_basis" varchar(8) DEFAULT 'received' NOT NULL,
  PRIMARY KEY ("org_id", "party_id")
);
