CREATE TABLE IF NOT EXISTS "lot_job_cards" (
  "lot_id" uuid PRIMARY KEY NOT NULL REFERENCES "inventory_lots"("id") ON DELETE cascade,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "shade" varchar(80),
  "wash" varchar(80),
  "promised_date" date,
  "note" varchar(500),
  "updated_by" uuid,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lot_job_cards_org_idx" ON "lot_job_cards" ("org_id","promised_date");
