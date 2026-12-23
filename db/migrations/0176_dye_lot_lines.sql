CREATE TABLE "dye_lot_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "dye_lot_id" uuid NOT NULL REFERENCES "dye_lots"("id") ON DELETE cascade,
  "lot_id" uuid NOT NULL REFERENCES "inventory_lots"("id") ON DELETE cascade,
  "rolls" integer,
  "kg" numeric(20,6) NOT NULL,
  "gate_kg" numeric(20,6),
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "dye_lot_lines_lot_unique" ON "dye_lot_lines" ("dye_lot_id","lot_id");
--> statement-breakpoint
CREATE INDEX "dye_lot_lines_org_lot_idx" ON "dye_lot_lines" ("org_id","lot_id");
--> statement-breakpoint
ALTER TABLE "dye_lots" ADD COLUMN "process" varchar(16), ADD COLUMN "expected_date" date, ADD COLUMN "lab_dip" varchar(12);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN "dye_lot_id" uuid REFERENCES "dye_lots"("id") ON DELETE set null, ADD COLUMN "liquor_ratio" numeric(8,2);
--> statement-breakpoint
CREATE INDEX "process_batches_dye_lot_idx" ON "process_batches" ("org_id","dye_lot_id");
--> statement-breakpoint
ALTER TABLE "process_batch_lots" ADD COLUMN "rolls" integer;
--> statement-breakpoint
ALTER TABLE "lot_rolls" ADD COLUMN "dye_lot_id" uuid REFERENCES "dye_lots"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "liquor_ratio" numeric(8,2);
--> statement-breakpoint
INSERT INTO "dye_lot_lines" ("org_id","dye_lot_id","lot_id","rolls","kg","gate_kg")
SELECT lr."org_id", lr."dye_lot_id", lr."lot_id", lr."rolls_received", l."orig_qty", lr."weight_gate"
FROM "lot_receiving" lr JOIN "inventory_lots" l ON l."id" = lr."lot_id" WHERE lr."dye_lot_id" IS NOT NULL AND l."remaining_qty" = l."orig_qty" AND NOT EXISTS (
  SELECT 1 FROM "process_batch_lots" a JOIN "process_batches" b ON b."id" = a."batch_id"
  JOIN "process_batch_lots" o ON o."batch_id" = a."batch_id" LEFT JOIN "lot_receiving" x ON x."lot_id" = o."lot_id"
  WHERE a."lot_id" = lr."lot_id" AND b."status" <> 'Cancelled' AND x."dye_lot_id" IS DISTINCT FROM lr."dye_lot_id");
--> statement-breakpoint
UPDATE "lot_rolls" r SET "dye_lot_id" = d."dye_lot_id" FROM "dye_lot_lines" d WHERE d."lot_id" = r."lot_id";
--> statement-breakpoint
UPDATE "dye_lots" d SET
  "process" = (SELECT max(lr."process") FROM "lot_receiving" lr WHERE lr."dye_lot_id" = d."id"),
  "expected_date" = (SELECT min(c."promised_date") FROM "dye_lot_lines" x JOIN "lot_job_cards" c ON c."lot_id" = x."lot_id" WHERE x."dye_lot_id" = d."id");
--> statement-breakpoint
UPDATE "process_batches" b SET "dye_lot_id" = s."dye_lot_id" FROM (
  SELECT pl."batch_id", (array_agg(x."dye_lot_id"))[1] AS "dye_lot_id"
  FROM "process_batch_lots" pl LEFT JOIN "dye_lot_lines" x ON x."lot_id" = pl."lot_id"
  GROUP BY pl."batch_id" HAVING count(x."dye_lot_id") = count(*) AND count(DISTINCT x."dye_lot_id") = 1
) s WHERE b."id" = s."batch_id";
