-- What a load cost to RUN, apart from its dyes and chemicals: the machine's labour and overhead for the hours it ran, plus the utilities it
-- used (power, steam, water, effluent). A costing record only: nothing posts to the ledger from it (labour is already booked through payroll, so
-- an absorption entry would count it twice). Additive: one small table of per-unit utility rates and three nullable columns on the load.
CREATE TABLE "utility_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "kind" varchar(16) NOT NULL,
  "unit" varchar(16) NOT NULL,
  "rate" numeric(18,6) NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "utility_rates_org_kind_unique" ON "utility_rates" ("org_id", "kind");
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "utility_usage" jsonb;
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "service_cost" numeric(18, 4);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "service_cost_detail" jsonb;
