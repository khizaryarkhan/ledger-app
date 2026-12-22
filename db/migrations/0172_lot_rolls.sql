CREATE TABLE IF NOT EXISTS "lot_rolls" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "lot_id" uuid NOT NULL REFERENCES "inventory_lots"("id") ON DELETE cascade,
  "roll_no" integer NOT NULL,
  "tag" varchar(40),
  "weight" numeric(20,6) NOT NULL CHECK ("weight" > 0),
  "batch_id" uuid REFERENCES "process_batches"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lot_rolls_lot_no_unique" ON "lot_rolls" ("lot_id","roll_no");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lot_rolls_batch_idx" ON "lot_rolls" ("org_id","batch_id");
