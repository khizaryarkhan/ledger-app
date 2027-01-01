-- The colour card: a second light, extra dark as a depth, fluorescent, and the swatch itself (its reading and its photo).
-- Widening and adding only. A colour already saved as dark stays dark.
ALTER TABLE "shades" ALTER COLUMN "depth" TYPE varchar(12);
--> statement-breakpoint
ALTER TABLE "service_rates" ALTER COLUMN "depth" TYPE varchar(12);
--> statement-breakpoint
ALTER TABLE "shades"
  ADD COLUMN "light_source2" varchar(8),
  ADD COLUMN "fluorescent" boolean NOT NULL DEFAULT false,
  ADD COLUMN "reading" jsonb,
  ADD COLUMN "photo_url" text,
  ADD COLUMN "photo_type" varchar(64),
  ADD COLUMN "photo_name" varchar(255);
