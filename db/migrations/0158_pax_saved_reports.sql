-- PAX Console saved reports (Stage 2, "just me"): a named lookup RECIPE, never figures.
-- ADDITIVE: one new table and two indexes. Nothing existing is touched.
CREATE TABLE IF NOT EXISTS "pax_saved_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "owner_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "title" varchar(80) NOT NULL,
  "definition" jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "last_run_at" timestamp
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pax_saved_reports_owner_idx" ON "pax_saved_reports" ("org_id", "owner_user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pax_saved_reports_one_name" ON "pax_saved_reports" ("org_id", "owner_user_id", lower("title"));
