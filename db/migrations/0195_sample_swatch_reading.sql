-- The spectrophotometer reading of the colour a customer asks for, before anything is dyed. Nullable: older samples have none.
ALTER TABLE "dye_samples" ADD COLUMN IF NOT EXISTS "reading" jsonb;
