-- Formulas, trials and a formula snapshot on a machine load (docs/prd-toll-dyeing.md Phase 3; industry-neutral).
-- Additive only: three new tables and two nullable columns on process_batches.
-- A formula is an ingredient list given as a % of the load's weight or an amount per litre of medium, versioned,
-- optionally for one customer, approved before production may use it. A trial is a small sample the customer approves.
CREATE TABLE "formulas" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "code" varchar(32) NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "name" varchar(128) NOT NULL,
  "party_id" uuid,
  "item_id" uuid,
  "base_material" varchar(128),
  "reference" varchar(64),
  "status" varchar(12) DEFAULT 'Draft' NOT NULL,
  "medium_ratio" numeric(12,6),
  "process_notes" text,
  "parent_id" uuid,
  "approved_by" uuid,
  "approved_at" timestamp,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "formulas_org_code_version_unique" ON "formulas" ("org_id", lower("code"), "version");
--> statement-breakpoint
CREATE INDEX "formulas_org_status_idx" ON "formulas" ("org_id", "status");
--> statement-breakpoint
CREATE TABLE "formula_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "formula_id" uuid NOT NULL REFERENCES "formulas"("id") ON DELETE CASCADE,
  "item_id" uuid NOT NULL,
  "basis" varchar(10) NOT NULL,
  "amount" numeric(20,6) NOT NULL,
  "unit" varchar(16),
  "step" varchar(64),
  "sort_order" integer DEFAULT 0 NOT NULL,
  "note" varchar(255)
);
--> statement-breakpoint
CREATE INDEX "formula_lines_formula_idx" ON "formula_lines" ("formula_id");
--> statement-breakpoint
CREATE TABLE "formula_trials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "formula_id" uuid NOT NULL REFERENCES "formulas"("id") ON DELETE CASCADE,
  "sample_ref" varchar(64),
  "sent_date" date,
  "decision" varchar(12) DEFAULT 'Pending' NOT NULL,
  "decided_date" date,
  "notes" text,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "formula_trials_formula_idx" ON "formula_trials" ("formula_id");
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "formula_id" uuid;
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "formula_snapshot" jsonb;
