-- The colour file itself, kept as it came beside the reading taken from it. One per sample, lab dip or colour; a new file replaces it.
CREATE TABLE IF NOT EXISTS "colour_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "sample_id" uuid REFERENCES "dye_samples"("id") ON DELETE cascade,
  "dip_id" uuid REFERENCES "lab_dips"("id") ON DELETE cascade,
  "shade_id" uuid REFERENCES "shades"("id") ON DELETE cascade,
  "file_name" varchar(255) NOT NULL,
  "content" text NOT NULL,
  "created_by" uuid,
  "created_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "colour_files_one_owner" CHECK (num_nonnulls("sample_id", "dip_id", "shade_id") = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "colour_files_sample_unique" ON "colour_files" ("sample_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "colour_files_dip_unique" ON "colour_files" ("dip_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "colour_files_shade_unique" ON "colour_files" ("shade_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "colour_files_org_idx" ON "colour_files" ("org_id");
