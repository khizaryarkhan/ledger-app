-- The light a shade is judged under (D65, TL84, …). Nullable: older shades have none on record.
ALTER TABLE "shades" ADD COLUMN IF NOT EXISTS "light_source" varchar(8);
