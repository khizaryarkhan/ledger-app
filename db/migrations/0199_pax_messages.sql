-- A saved report may be sent to its owner by email. Null send_hour = not sent. Days are 1 (Monday) to 7; month_day is 1 to 28.
ALTER TABLE "pax_saved_reports" ADD COLUMN IF NOT EXISTS "send_days" integer[], ADD COLUMN IF NOT EXISTS "send_month_day" integer, ADD COLUMN IF NOT EXISTS "send_hour" integer, ADD COLUMN IF NOT EXISTS "send_time_zone" varchar(64), ADD COLUMN IF NOT EXISTS "last_sent_on" date, ADD COLUMN IF NOT EXISTS "send_note" varchar(255);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pax_saved_reports_send_idx" ON "pax_saved_reports" ("org_id") WHERE "send_hour" IS NOT NULL;
--> statement-breakpoint
-- What each person asked to be told about. "told" keeps which problems they already know of, never a figure; "rev" is what a run claims before it sends.
CREATE TABLE IF NOT EXISTS "pax_alerts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "kind" varchar(24) NOT NULL,
  "threshold" numeric(8, 2),
  "time_zone" varchar(64) NOT NULL,
  "told" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "rev" integer DEFAULT 0 NOT NULL,
  "last_sent_at" timestamp,
  "note" varchar(255),
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pax_alerts_unique" ON "pax_alerts" ("org_id","user_id","kind");
