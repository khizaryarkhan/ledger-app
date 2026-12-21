-- An item that is a customer's goods (their fabric, their parts), never bought, sold, costed or an ingredient.
-- Hidden from Products & Services and every item picker; listed in the Co-Manufacturer menu. Additive: every existing item is false.
ALTER TABLE "ap_items" ADD COLUMN IF NOT EXISTS "customer_material" boolean NOT NULL DEFAULT false;
