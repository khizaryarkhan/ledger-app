-- One person may hold several dye house jobs (lib/dyeing/work-roles.ts, jobsText): "store+buyer". Widening only; no row changes.
ALTER TABLE "user_organisations" ALTER COLUMN "work_role" TYPE varchar(160);
--> statement-breakpoint
ALTER TABLE "org_roles" ALTER COLUMN "preset" TYPE varchar(160);
