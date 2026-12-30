-- A spectrophotometer reading kept with a lab dip: the standard, the dip and the difference (DipReading, lib/dyeing/colour-reading.ts).
ALTER TABLE "lab_dips" ADD COLUMN "reading" jsonb;
