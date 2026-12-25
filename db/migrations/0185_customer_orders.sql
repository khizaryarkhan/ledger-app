CREATE TABLE "dye_orders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "order_no" varchar(32) NOT NULL,
  "party_id" uuid NOT NULL,
  "customer_ref" varchar(64),
  "ref_key" varchar(64),
  "order_date" date NOT NULL,
  "expected_date" date,
  "note" text,
  "status" varchar(12) DEFAULT 'Open' NOT NULL,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "dye_orders_ref_unique" ON "dye_orders" ("org_id", "party_id", "ref_key") WHERE "ref_key" IS NOT NULL AND "status" <> 'Cancelled';
--> statement-breakpoint
CREATE INDEX "dye_orders_org_idx" ON "dye_orders" ("org_id", "party_id");
--> statement-breakpoint
CREATE TABLE "dye_order_fabrics" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "order_id" uuid NOT NULL REFERENCES "dye_orders"("id") ON DELETE cascade,
  "item_id" uuid NOT NULL,
  "style_no" varchar(64),
  "req_gsm" numeric(10, 2),
  "req_width" numeric(10, 3),
  "req_width_form" varchar(4),
  "processes" text[],
  "finishes" text[],
  "sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "dye_order_fabrics_order_idx" ON "dye_order_fabrics" ("order_id");
--> statement-breakpoint
CREATE TABLE "dye_order_colours" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "order_id" uuid NOT NULL REFERENCES "dye_orders"("id") ON DELETE cascade,
  "shade_id" uuid NOT NULL REFERENCES "shades"("id"),
  "lab_dip" varchar(12),
  "lab_dip_approved_on" date,
  "expected_date" date,
  "sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "dye_order_colours_order_idx" ON "dye_order_colours" ("order_id");
--> statement-breakpoint
CREATE TABLE "dye_order_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE cascade,
  "order_id" uuid NOT NULL REFERENCES "dye_orders"("id") ON DELETE cascade,
  "colour_id" uuid NOT NULL REFERENCES "dye_order_colours"("id") ON DELETE cascade,
  "fabric_id" uuid NOT NULL REFERENCES "dye_order_fabrics"("id") ON DELETE cascade,
  "kg" numeric(20, 6) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "dye_order_lines_unique" ON "dye_order_lines" ("colour_id", "fabric_id");
--> statement-breakpoint
CREATE INDEX "dye_order_lines_order_idx" ON "dye_order_lines" ("order_id");
--> statement-breakpoint
ALTER TABLE "lot_receiving" ADD COLUMN "order_line_id" uuid REFERENCES "dye_order_lines"("id");
--> statement-breakpoint
CREATE INDEX "lot_receiving_order_line_idx" ON "lot_receiving" ("order_line_id") WHERE "order_line_id" IS NOT NULL;
