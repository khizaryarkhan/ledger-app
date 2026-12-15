-- Data points mapping, phase 1 (QuickBooks Rep and Region). ADDITIVE: nothing is back-filled and no
-- existing row changes. A company with no mapping behaves exactly as before.
--   invoices.source_tags      raw Class / Location / custom-field values read off the QuickBooks invoice
--   data_point_mappings       where each data point (rep, region) is read from, per organisation
--   data_point_value_maps     how each source value matches a rep or region
--   data_point_settings       progress of the one-time re-read of invoices from QuickBooks
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "source_tags" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_point_mappings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "data_point" varchar(16) NOT NULL,
  "source_kind" varchar(24) NOT NULL,
  "source_ref" varchar(64),
  "source_label" varchar(255),
  "line_rule" varchar(12) DEFAULT 'largest' NOT NULL,
  "mode" varchar(16) DEFAULT 'fill_blanks' NOT NULL,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_point_mappings_org_point_unique" ON "data_point_mappings" ("org_id", "data_point");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_point_value_maps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "data_point" varchar(16) NOT NULL,
  "source_value" varchar(255) NOT NULL,
  "value_key" varchar(255) NOT NULL,
  "target_id" uuid,
  "skipped" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "data_point_value_maps_unique" ON "data_point_value_maps" ("org_id", "data_point", "value_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "data_point_settings" (
  "org_id" uuid PRIMARY KEY NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "backfill_status" varchar(12) DEFAULT 'idle' NOT NULL,
  "backfill_cursor" integer DEFAULT 0 NOT NULL,
  "backfill_done" integer DEFAULT 0 NOT NULL,
  "backfill_error" text,
  "last_resolved_at" timestamp,
  "last_summary" jsonb,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
