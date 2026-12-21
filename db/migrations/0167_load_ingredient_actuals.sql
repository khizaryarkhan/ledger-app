-- What the operator actually weighed for a load, lot by lot: [{ itemId, picks: [{ lotId, qty }] }]. When an ingredient is here, using the
-- load's ingredients up takes exactly those lots and quantities instead of the formula's planned quantity from the oldest lot.
-- Nullable: a load nobody weighed has none and behaves exactly as before. See lib/accounting/load-ingredients.ts.
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "ingredient_actuals" jsonb;
