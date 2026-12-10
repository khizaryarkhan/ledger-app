-- EDI gateway monitoring. ADDITIVE: two nullable columns on edi_gateways, nothing back-filled.
--   status     the courier's last host report (disk free, TLS certificate days left, backup age); see lib/edi/gateway-health.ts
--   status_at  when it was reported; a report older than 30 minutes is not judged
ALTER TABLE "edi_gateways" ADD COLUMN IF NOT EXISTS "status" jsonb;
--> statement-breakpoint
ALTER TABLE "edi_gateways" ADD COLUMN IF NOT EXISTS "status_at" timestamp;
