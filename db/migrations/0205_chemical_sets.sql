-- Standard chemicals for a dye type, by how much dye there is in total. A lab dip is filled in from one.
CREATE TABLE IF NOT EXISTS "chemical_sets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "name" varchar(60) NOT NULL,
  "process" varchar(20),
  "ratio" numeric(8, 2),
  "limits" jsonb NOT NULL,
  "lines" jsonb NOT NULL,
  "created_by" uuid,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "chemical_sets_org_name_unique" ON "chemical_sets" ("org_id", lower("name"));
