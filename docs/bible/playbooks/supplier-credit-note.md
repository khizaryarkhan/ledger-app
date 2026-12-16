---
id: supplier-credit-note
title: Record a supplier credit note (VendorCredit)
triggers: ["supplier credit note", "credit from <supplier>", "we returned goods to <supplier>", "supplier gave us a refund on the bill", "vendor credit", "debit note to supplier"]
chapters: [11-documents-and-posting, 30-purchasing-and-payables, 32-parties-and-master-data, 40-inventory-and-costing, 42-posting-groups-and-account-roles, 72-ai-console-and-mcp]
---
# Record a supplier credit note (VendorCredit)

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Say "please review the card", never "done".

**Talk in business words.** Supplier name, their credit note number, the bill it relates to (BILL-0012), the reason in words ("damaged goods"), account and item names, amounts with currency. Never ids, codes like `price_adjustment`, routes or field names Write dates as 15 Dec 2026 and amounts as 12,500.00 USD (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Normal shape: one lookup step, (ask once), propose; applying it to a bill is a second, separate card.

## Where the books are
Books in QuickBooks: never use `/api/documents` (lib/pax/prompt.ts). With `qbo_api` proposals allowed (admins), read one existing `VendorCredit` to copy QuickBooks' shape and propose `qbo_api` POST `vendorcredit` (lib/pax/knowledge.ts QuickBooks recipe); otherwise tell the user to enter it in QuickBooks. Xero or Sage: enter it there.

## Steps (books in the app)
1. **One lookup step:**
   - `api_get` `/api/payables/suppliers` with query `search=<name>` and `fields:["id","name","currency","status"]` (app/api/payables/suppliers/route.ts).
   - `api_get` `/api/search` with query `q=<their credit note number>`: a ledger entry with that reference means it may be recorded already (lib/search.ts). Posting does not refuse a repeated reference (known-issues #5).
   - `api_get` `/api/accounting/accounts` with `fields:["id","name","type","code"]` for the account each line credits (app/api/accounting/[entity]/route.ts).
2. **If needed, one more step:** `api_get` `/api/transactions/open` with query `side=vendor&partyId=<id>` for the supplier's open bills (to name the bill in the memo and to apply later); `api_get` `/api/inventory/items` with `fields:["id","name","code","productType"]` when goods went back.
3. **Ask once** for what is still missing (below).
4. **Propose:** `api_write` POST `/api/documents/VendorCredit` with body
   `{ date, partyType:"Vendor", partyId, reference:<their credit no.>, reasonCode, goodsReturned, receivedDate?, memo:"Credit against BILL-0012", currency?, exchangeRate?, lines:[{ accountId | itemId, description, qty?, rate?, amount, taxRateId? }] }`
   (lib/accounting/documents.ts `PostDocInput`). `reasonCode` is required for a credit raised by a person (app/api/documents/[type]/route.ts `requireReason`); it is one of `price_adjustment, goods_returned, damaged, wrong_item, short_delivery, billing_error, discount, goodwill, other` (lib/accounting/entry-reasons.ts `CREDIT_REASONS`).
5. **Applying it to a bill** is a second card, after the credit is applied: read `/api/transactions/credits` (side=vendor) and `/api/transactions/open` for the ids, then propose `POST /api/documents/BillPayment` with `amount: 0`, `allocations:[{ targetId:<bill entry id>, amount }]` and `creditApplications:[{ sourceId:<credit entry id>, amount }]` (see `pay-a-supplier-bill`). Posting the credit does not apply it to any bill (chapter 11).

## Ask the user (once, all together)
- Why the supplier is crediting you, if the paper does not say. Offer the reasons in words: price adjustment, goods returned, damaged, wrong item, short delivery, billing error, discount, goodwill, other.
- Did the goods physically go back? Yes: stock leaves that supplier's lots. No: a price credit, no stock moves.
- The account or item for each line you cannot match exactly.
- Which bill it relates to, when the supplier has several open bills.
- Apply it to that bill now (a second card), or leave it as unapplied credit?
- A credit larger than the bill's open balance; tax different from the bill's; a total that does not add up; a closed-period date.

## Matching rules
- Supplier and currency must equal the bill's (chapter 32).
- Goods returned: lines need the item and a quantity; stock leaves the lots THAT supplier supplied at lot cost, and any gap between the credit and lot cost goes to purchase price variance. Price credit on a stocked item: credits purchase price variance, never inventory (lib/accounting/documents.ts `planDocumentInventory`).
- One tax method per document (known-issues #7).

## Never do
- Never pick a reason the user or the paper did not give.
- Never tick goods returned unless goods physically went back.
- Never apply the credit to a bill the user did not choose.
- Never post to `/api/documents` when the books are in QuickBooks, Xero or Sage.

## What Apply does
Dr Accounts Payable (supplier as name) for the gross; Cr expense, inventory or purchase price variance per line; Cr input tax. It leaves an unapplied supplier credit, not linked to any bill and not in the Payables bill list; numbered VC- (chapter 11 "Supplier credit", lib/accounting/documents.ts).

## Refusals and what to tell the user
- "Choose why this credit is being given." / "Unknown reason." -> which reason?
- "Choose the supplier from the list — returned goods go back into (or out of) the lots that party's transactions moved." -> needs the supplier record.
- A stock shortage on that supplier's lots (available, allocated and requested quantities named) -> offer a price credit instead (lib/inventory/valuation.ts).
- Purchase price variance not mapped on a posting group -> an admin maps it (chapter 42).
- "The books are closed through ..." / "Received date can't be in the future."

## Known gaps
- No tool reads the uploaded credit note; the user types or pastes it (lib/pax/tools.ts).
- No duplicate guard at posting (known-issues #5).
- The sourcing check exempts supplier credits, so a credit can name an item never bought from that supplier; ask if the item is not linked (lib/inventory/sourcing-server.ts).
- A credit-only application (amount 0) posts no journal entry (lib/accounting/documents.ts); re-read the open bills to confirm.
