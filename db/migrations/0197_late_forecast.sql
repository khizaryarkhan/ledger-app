-- Days this dye house needs from dyeing to out of the door. Null = measured from its own past batches.
ALTER TABLE "receiving_settings" ADD COLUMN IF NOT EXISTS "days_after_dyeing" integer;
--> statement-breakpoint
-- People who asked for the morning message about dates at risk, each at their own hour in their own time zone.
CREATE TABLE IF NOT EXISTS "morning_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "hour" integer NOT NULL,
  "time_zone" varchar(64) NOT NULL,
  "last_sent_on" date,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "morning_messages_unique" ON "morning_messages" ("org_id","user_id");
