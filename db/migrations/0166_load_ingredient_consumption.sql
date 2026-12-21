-- A finished load that carries a formula uses up its dyes and chemicals. These record that it has happened (the claim that stops
-- a second consumption), what it cost, and the ledger entry it posted. All nullable: a load with no formula, and every load
-- made before this, has none of them. See lib/accounting/load-ingredients.ts.
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "consumed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "ingredient_cost" numeric(18, 4);
--> statement-breakpoint
ALTER TABLE "process_batches" ADD COLUMN IF NOT EXISTS "consumption_entry_id" uuid;
