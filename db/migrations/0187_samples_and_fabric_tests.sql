-- Samples a customer sends to get an answer (never stock), and what the lab found when it tested a sample or a received lot.
-- Additive. docs/prd-sample-to-bulk.md, slice 1.
CREATE TABLE "dye_samples" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "sample_no" varchar(32) NOT NULL,
  "party_id" uuid NOT NULL,
  "received_date" date NOT NULL,
  "has_fabric" boolean DEFAULT true NOT NULL,
  "shade_id" uuid REFERENCES "shades"("id"),
  "colour" varchar(120),
  "stated_fabric" varchar(255),
  "received_item_id" uuid,
  "item_id" uuid,
  "grams" numeric(12, 3),
  "size" varchar(60),
  "has_standard" boolean DEFAULT false NOT NULL,
  "standard_place" varchar(120),
  "customer_ref" varchar(64),
  "needed_by" date,
  "note" text,
  "photo_url" text,
  "photo_name" varchar(255),
  "photo_type" varchar(128),
  "status" varchar(12) DEFAULT 'Open' NOT NULL,
  "status_reason" varchar(255),
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "dye_samples_no_unique" ON "dye_samples" ("org_id", "sample_no");
--> statement-breakpoint
CREATE INDEX "dye_samples_party_idx" ON "dye_samples" ("org_id", "party_id");
--> statement-breakpoint
CREATE TABLE "fabric_tests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "sample_id" uuid REFERENCES "dye_samples"("id") ON DELETE cascade,
  "lot_id" uuid REFERENCES "inventory_lots"("id") ON DELETE cascade,
  "revision" integer NOT NULL,
  "test_date" date NOT NULL,
  "tested_by" varchar(80),
  "method" varchar(120),
  "note" varchar(500),
  "figures" jsonb NOT NULL,
  "item_before" uuid,
  "item_after" uuid NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "fabric_tests_one_subject" CHECK (("sample_id" IS NULL) <> ("lot_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "fabric_tests_sample_unique" ON "fabric_tests" ("sample_id", "revision") WHERE "sample_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "fabric_tests_lot_unique" ON "fabric_tests" ("lot_id", "revision") WHERE "lot_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "fabric_tests_item_idx" ON "fabric_tests" ("org_id", "item_after");
