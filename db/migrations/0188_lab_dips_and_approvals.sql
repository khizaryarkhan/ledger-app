-- Lab dips of a sample, each with the amounts it was dyed with, and the colour approval a customer's yes creates.
-- Additive. docs/prd-sample-to-bulk.md, slice 2.
ALTER TABLE "formulas" ADD COLUMN "shade_id" uuid REFERENCES "shades"("id");
--> statement-breakpoint
CREATE TABLE "colour_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "approval_no" varchar(32) NOT NULL,
  "party_id" uuid NOT NULL,
  "shade_id" uuid NOT NULL REFERENCES "shades"("id"),
  "item_id" uuid NOT NULL,
  "formula_id" uuid NOT NULL REFERENCES "formulas"("id"),
  "dip_id" uuid NOT NULL,
  "approved_on" date NOT NULL,
  "withdrawn_on" date,
  "withdrawn_reason" varchar(255),
  "withdrawn_fabrics" uuid[],
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "colour_approvals_no_unique" ON "colour_approvals" ("org_id", "approval_no");
--> statement-breakpoint
CREATE INDEX "colour_approvals_party_idx" ON "colour_approvals" ("org_id", "party_id", "shade_id");
--> statement-breakpoint
CREATE TABLE "colour_approval_fabrics" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "approval_id" uuid NOT NULL REFERENCES "colour_approvals"("id") ON DELETE cascade,
  "shade_id" uuid NOT NULL REFERENCES "shades"("id"),
  "item_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "colour_approval_fabrics_unique" ON "colour_approval_fabrics" ("org_id", "shade_id", "item_id");
--> statement-breakpoint
CREATE INDEX "colour_approval_fabrics_approval_idx" ON "colour_approval_fabrics" ("approval_id");
--> statement-breakpoint
CREATE TABLE "lab_dips" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "sample_id" uuid NOT NULL REFERENCES "dye_samples"("id") ON DELETE cascade,
  "round" integer NOT NULL,
  "option" varchar(1) NOT NULL,
  "recipe" jsonb NOT NULL,
  "swatch_place" varchar(120),
  "note" varchar(500),
  "sent_date" date,
  "decision" varchar(12) DEFAULT 'Pending' NOT NULL,
  "decided_on" date,
  "said_by" varchar(80),
  "reason" varchar(20),
  "answer_note" varchar(500),
  "formula_id" uuid REFERENCES "formulas"("id"),
  "approval_id" uuid REFERENCES "colour_approvals"("id") ON DELETE set null,
  "photo_url" text,
  "photo_name" varchar(255),
  "photo_type" varchar(128),
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "lab_dips_place_unique" ON "lab_dips" ("sample_id", "round", "option");
--> statement-breakpoint
CREATE INDEX "lab_dips_org_idx" ON "lab_dips" ("org_id", "decision");
