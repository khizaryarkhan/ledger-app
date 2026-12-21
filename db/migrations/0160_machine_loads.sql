-- Machine capacity and load splitting (docs/prd-toll-dyeing.md Phase 2; industry-neutral).
-- Additive only. Every new work_centres column is nullable (or defaulted), so an existing work centre has no
-- capacity limit and behaves exactly as before.
ALTER TABLE "work_centres" ADD COLUMN "kind" varchar(16);
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "max_load" numeric(20,6);
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "min_load" numeric(20,6);
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "load_uom" varchar(16);
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "cycle_hours" numeric(16,6);
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "parallel_units" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE TABLE "process_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "batch_no" varchar(32),
  "work_centre_id" uuid NOT NULL REFERENCES "work_centres"("id"),
  "mo_id" uuid,
  "seq" integer DEFAULT 1 NOT NULL,
  "planned_qty" numeric(20,6) NOT NULL,
  "status" varchar(12) DEFAULT 'Planned' NOT NULL,
  "planned_start" date,
  "owner_party_id" uuid,
  "note" varchar(255),
  "started_at" timestamp,
  "ended_at" timestamp,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "process_batches_org_idx" ON "process_batches" ("org_id", "work_centre_id", "status");
--> statement-breakpoint
CREATE INDEX "process_batches_mo_idx" ON "process_batches" ("org_id", "mo_id");
--> statement-breakpoint
CREATE TABLE "process_batch_lots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "batch_id" uuid NOT NULL REFERENCES "process_batches"("id") ON DELETE CASCADE,
  "lot_id" uuid NOT NULL,
  "qty" numeric(20,6) NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "process_batch_lots_batch_idx" ON "process_batch_lots" ("batch_id");
--> statement-breakpoint
CREATE INDEX "process_batch_lots_lot_idx" ON "process_batch_lots" ("org_id", "lot_id");
