ALTER TABLE "shades" ADD COLUMN "color_ref" varchar(64);
--> statement-breakpoint
CREATE TABLE "test_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "dye_lot_id" uuid NOT NULL REFERENCES "dye_lots"("id") ON DELETE cascade,
  "party_id" uuid NOT NULL,
  "report_no" varchar(32) NOT NULL,
  "revision" integer NOT NULL,
  "result" varchar(4) NOT NULL,
  "computed_result" varchar(4) NOT NULL,
  "concession_reason" varchar(255),
  "tested_by" varchar(128),
  "test_date" date NOT NULL,
  "note" varchar(255),
  "header" jsonb NOT NULL,
  "lines" jsonb NOT NULL,
  "limits" jsonb NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "test_reports_revision" ON "test_reports" ("org_id","dye_lot_id","revision");
--> statement-breakpoint
CREATE TABLE "test_limits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "party_id" uuid,
  "limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "report_required" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "test_limits_scope" ON "test_limits" ("org_id", coalesce("party_id", '00000000-0000-0000-0000-000000000000'::uuid));
