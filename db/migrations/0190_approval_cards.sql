-- The approval card: a long random code per colour approval (printed as a QR code), what the store saw at the gate, and how firmly
-- bulk fabric with no approved shade waits. Additive: the rule starts Off, so nothing changes until an organisation chooses.
ALTER TABLE "colour_approvals" ADD COLUMN "card_code" varchar(32) DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "colour_approvals_card_unique" ON "colour_approvals" ("card_code");
--> statement-breakpoint
ALTER TABLE "lot_receiving" ADD COLUMN "fabric_check" varchar(3);
--> statement-breakpoint
ALTER TABLE "lot_receiving" ADD COLUMN "fabric_check_note" varchar(255);
--> statement-breakpoint
ALTER TABLE "receiving_settings" ADD COLUMN "approval_rule" varchar(4) DEFAULT 'off' NOT NULL;
