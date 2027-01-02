-- The strength a dye's lab bottle is made up at, in %. Empty = the usual 1%. 0 = weighed dry.
ALTER TABLE "ap_items" ADD COLUMN IF NOT EXISTS "lab_strength" numeric(6, 3);
