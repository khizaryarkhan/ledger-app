-- PAX Console proposes changes by default (product owner, 2026-12-15: "any user should be able to do
-- anything by just prompting"). Every change still waits for the person's Apply click. Existing rows are
-- turned on too: under the old default the switch was off because nobody had chosen, not because an admin
-- chose off. An admin can still switch it off under Admin controls.
ALTER TABLE "pax_org_settings" ALTER COLUMN "writes_enabled" SET DEFAULT true;
--> statement-breakpoint
UPDATE "pax_org_settings" SET "writes_enabled" = true WHERE "writes_enabled" = false;
