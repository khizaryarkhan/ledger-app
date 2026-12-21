-- Process tracking and loss (docs/prd-toll-dyeing.md Phase 4; industry-neutral).
-- Additive only: nullable columns on process_batches, plus two new tables.
--  * a finished load records the quantity actually put in and taken out, who ran it, and a note;
--  * a re-run is a new load linked to a finished one with a reason code;
--  * checks are recorded per load (pass / fail / hold); the load's quality status is DERIVED from them, never stored;
--  * a loss tolerance per customer (or an organisation-wide default) decides when a loss is reported as abnormal.
ALTER TABLE "process_batches" ADD COLUMN "actual_in_qty" numeric(20,6);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "actual_out_qty" numeric(20,6);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "operator" varchar(128);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "completion_note" varchar(255);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "rerun_of_id" uuid;
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "rerun_reason" varchar(16);
--> statement-breakpoint
CREATE INDEX "process_batches_rerun_idx" ON "process_batches" ("rerun_of_id");
--> statement-breakpoint
CREATE TABLE "load_checks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "batch_id" uuid NOT NULL REFERENCES "process_batches"("id") ON DELETE CASCADE,
  "name" varchar(64) NOT NULL,
  "result" varchar(8) NOT NULL,
  "value" varchar(64),
  "note" varchar(255),
  "checked_by" uuid,
  "checked_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "load_checks_batch_idx" ON "load_checks" ("batch_id");
--> statement-breakpoint
CREATE TABLE "loss_tolerances" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "party_id" uuid,
  "tolerance_pct" numeric(8,4) NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "loss_tolerances_org_party_unique" ON "loss_tolerances" ("org_id", coalesce("party_id", '00000000-0000-0000-0000-000000000000'::uuid));
