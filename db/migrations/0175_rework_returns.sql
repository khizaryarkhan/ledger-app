ALTER TABLE "client_receipts" ADD COLUMN IF NOT EXISTS "kind" varchar(8) DEFAULT 'receipt' NOT NULL;
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "rework_line_id" uuid;
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "from_return" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_batches_rework_idx" ON "process_batches" ("org_id", "rework_line_id") WHERE "rework_line_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rework_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "receipt_id" uuid NOT NULL REFERENCES "client_receipts"("id") ON DELETE cascade,
  "line_no" integer DEFAULT 1 NOT NULL,
  "lot_id" uuid NOT NULL,
  "delivery_line_id" uuid,
  "original_batch_id" uuid,
  "no_original" boolean DEFAULT false NOT NULL,
  "item_id" uuid NOT NULL,
  "shade_id" uuid REFERENCES "shades"("id"),
  "rolls_gate" integer,
  "weight_gate" numeric(20,6),
  "method" varchar(6),
  "rolls_received" integer,
  "weight_received" numeric(20,6) NOT NULL,
  "rolls" text,
  "diff_reason" varchar(16),
  "diff_note" varchar(255),
  "reason" varchar(60) NOT NULL,
  "fault" varchar(8) DEFAULT 'review' NOT NULL,
  "work" varchar(8) NOT NULL,
  "charge" boolean DEFAULT false NOT NULL,
  "over_qty" numeric(20,6) DEFAULT 0 NOT NULL,
  "over_reason" varchar(255),
  "prior_card" jsonb
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rework_lines_lot_idx" ON "rework_lines" ("org_id", "lot_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rework_lines_receipt_idx" ON "rework_lines" ("receipt_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rework_reasons" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "name" varchar(60) NOT NULL,
  "name_key" varchar(60) NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rework_reasons_name_unique" ON "rework_reasons" ("org_id", "name_key");
