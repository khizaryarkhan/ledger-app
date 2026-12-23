ALTER TABLE "process_batches" ADD COLUMN "day_seq" integer, ADD COLUMN "start_override_reason" varchar(255);
--> statement-breakpoint
ALTER TABLE "work_centres" ADD COLUMN "shade_depths" text[], ADD COLUMN "boiled_out_at" timestamp;
--> statement-breakpoint
ALTER TABLE "dye_lots" ADD COLUMN "is_sample" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "receiving_settings" ADD COLUMN "lab_dip_processes" text[], ADD COLUMN "chem_lead_days" integer;
