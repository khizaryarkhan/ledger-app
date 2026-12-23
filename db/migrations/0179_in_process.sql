CREATE TABLE "batch_steps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "batch_id" uuid NOT NULL REFERENCES "process_batches"("id") ON DELETE cascade,
  "lot_id" uuid NOT NULL,
  "step" varchar(12) NOT NULL,
  "operator" varchar(128),
  "settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "measures" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "done_by" uuid,
  "done_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "batch_steps_unique" ON "batch_steps" ("batch_id","lot_id","step");
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "drained_at" timestamp, ADD COLUMN "drain_override_reason" varchar(255), ADD COLUMN "additions" jsonb;
--> statement-breakpoint
ALTER TABLE "process_batch_lots" ADD COLUMN "out_qty" numeric(20,6), ADD COLUMN "out_rolls" integer;
--> statement-breakpoint
ALTER TABLE "receiving_settings" ADD COLUMN "gsm_tolerance_pct" numeric(5,2);
