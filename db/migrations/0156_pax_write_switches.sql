ALTER TABLE "pax_org_settings" ADD COLUMN IF NOT EXISTS "email_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "pax_org_settings" ADD COLUMN IF NOT EXISTS "qbo_writes_enabled" boolean DEFAULT true NOT NULL;
