-- Loss claims (docs/prd-toll-dyeing.md Phase 5, slice 3; industry-neutral).
-- When the process loss on a customer's lot goes above the agreed tolerance, the loss can be raised as a claim: a record of the
-- quantity lost above tolerance, the amount agreed with the customer, and what became of it (waived, or credited).
-- A claim is about ONE customer lot. The stored statuses are Open, Agreed, Waived and Withdrawn; "credited" is DERIVED from a link to
-- the credit note (relation loss_claim_credit), so deleting the credit note frees the claim with no change to deleteDocument.
-- Additive: one new table, plus two unique indexes that make double claiming and double crediting impossible at the database.
CREATE TABLE "loss_claims" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "claim_no" varchar(32),
  "party_id" uuid NOT NULL,
  "lot_id" uuid NOT NULL,
  "loaded_qty" numeric(20,6) NOT NULL,
  "lost_qty" numeric(20,6) NOT NULL,
  "tolerance_pct" numeric(8,4) NOT NULL,
  "abnormal_qty" numeric(20,6) NOT NULL,
  "amount" numeric(18,2),
  "status" varchar(10) DEFAULT 'Open' NOT NULL,
  "note" varchar(255),
  "decided_at" timestamp,
  "created_by" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "loss_claims_org_idx" ON "loss_claims" ("org_id", "party_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX "loss_claims_lot_unique" ON "loss_claims" ("org_id", "lot_id") WHERE "status" <> 'Withdrawn';
--> statement-breakpoint
CREATE UNIQUE INDEX "transaction_links_loss_claim_credit_unique" ON "transaction_links" ("from_id") WHERE "relation" = 'loss_claim_credit';
