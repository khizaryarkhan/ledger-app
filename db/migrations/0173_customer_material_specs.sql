ALTER TABLE "ap_items" ADD COLUMN IF NOT EXISTS "material_spec" jsonb;
--> statement-breakpoint
ALTER TABLE "ap_items" ADD COLUMN IF NOT EXISTS "material_spec_key" text;
--> statement-breakpoint
ALTER TABLE "ap_items" ADD COLUMN IF NOT EXISTS "material_aliases" text[];
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ap_items_material_spec_unique" ON "ap_items" ("org_id", "material_spec_key") WHERE "material_spec_key" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ap_items_material_code_unique" ON "ap_items" ("org_id", "code") WHERE "material_spec_key" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "material_list_values" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "list" varchar(16) NOT NULL,
  "value" varchar(40) NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "material_list_values_unique" ON "material_list_values" ("org_id", "list", lower("value"));
