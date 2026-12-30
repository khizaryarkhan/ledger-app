-- A shade's colour (Navy, Green ...) apart from the customer's own shade name, and rates that depend on the work: colour, depth and
-- dye method. Additive: an existing rate has none of the three, so it goes on applying to all work.
ALTER TABLE "shades" ADD COLUMN "colour" varchar(16);
--> statement-breakpoint
ALTER TABLE "service_rates" ADD COLUMN "colour" varchar(16);
--> statement-breakpoint
ALTER TABLE "service_rates" ADD COLUMN "depth" varchar(8);
--> statement-breakpoint
ALTER TABLE "service_rates" ADD COLUMN "process" varchar(16);
--> statement-breakpoint
CREATE UNIQUE INDEX "service_rates_work_unique" ON "service_rates" ("org_id", coalesce("party_id", '00000000-0000-0000-0000-000000000000'::uuid), coalesce("goods_item_id", '00000000-0000-0000-0000-000000000000'::uuid), coalesce("colour", ''), coalesce("depth", ''), coalesce("process", '')) WHERE "status" = 'Active';
--> statement-breakpoint
DROP INDEX "service_rates_scope_unique";
