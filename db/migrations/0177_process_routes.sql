ALTER TABLE "work_centres" ADD COLUMN "steps" text[], ADD COLUMN "fabric_form" varchar(4), ADD COLUMN "changeover_minutes" integer;
--> statement-breakpoint
CREATE TABLE "process_routes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "name" varchar(60) NOT NULL,
  "process" varchar(16),
  "fabric_type" varchar(8),
  "form" varchar(4),
  "lycra" boolean,
  "steps" text[] NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "process_routes_org_idx" ON "process_routes" ("org_id");
--> statement-breakpoint
ALTER TABLE "dye_lot_lines" ADD COLUMN "route" text[];
