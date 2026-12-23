ALTER TABLE "dye_lots" ADD COLUMN "processes" text[];
--> statement-breakpoint
ALTER TABLE "lot_receiving" ADD COLUMN "processes" text[];
--> statement-breakpoint
ALTER TABLE "dye_lot_lines" ADD COLUMN "finishes" text[];
--> statement-breakpoint
UPDATE "dye_lots" SET "processes" = ARRAY["process"] WHERE "process" IS NOT NULL;
--> statement-breakpoint
UPDATE "lot_receiving" SET "processes" = ARRAY["process"] WHERE "process" IS NOT NULL;
