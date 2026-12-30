-- The custom role made for a dye house job (lib/dyeing/user-access.ts), found again by this even after it is renamed. One per job and organisation.
ALTER TABLE "org_roles" ADD COLUMN "preset" varchar(24);
--> statement-breakpoint
CREATE UNIQUE INDEX "org_roles_org_preset_unique" ON "org_roles" ("org_id", "preset") WHERE "preset" IS NOT NULL;
