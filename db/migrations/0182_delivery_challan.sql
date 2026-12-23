ALTER TABLE "customer_deliveries" ADD COLUMN "vehicle" varchar(40), ADD COLUMN "driver" varchar(80);
--> statement-breakpoint
ALTER TABLE "customer_delivery_lines" ADD COLUMN "challan" jsonb;
--> statement-breakpoint
UPDATE "document_sequences" SET "prefix" = 'DCD-' WHERE "doc_type" = 'CustomerDelivery' AND "prefix" = 'CD-';
