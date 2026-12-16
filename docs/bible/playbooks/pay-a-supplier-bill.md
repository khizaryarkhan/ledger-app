---
id: pay-a-supplier-bill
title: Pay a supplier bill (BillPayment), including partial payment and credits
triggers: ["pay <supplier>", "we paid bill BILL-0012", "record payment to supplier", "bank transfer to supplier for these invoices", "apply the credit note when paying", "partial payment to supplier"]
chapters: [11-documents-and-posting, 12-tax-currency-and-periods, 30-purchasing-and-payables, 32-parties-and-master-data, 72-ai-console-and-mcp]
---
# Pay a supplier bill (BillPayment)

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Say "please review the card", never "done". Cards expire after 30 minutes (`PROPOSAL_TTL_MS`, lib/pax/policy.ts).

**This records a payment that has already left the bank.** Nothing in the app moves money: there is no bank connection, and payment runs are a tracking list only (known-issues #16).

**Talk in business words.** Supplier names, bill numbers (BILL-0012) and the supplier's own invoice number, bank account names, amounts with currency. Never ids, routes, field names or JSON Write dates as 15 Dec 2026 and amounts as 12,500.00 USD (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Trust these routes (lib/pax/knowledge.ts `CHANGE_RULES`); do not probe with `list_api_routes`. Normal shape: supplier and bank accounts, open bills, (ask once), propose.

## Where the books are
- **Books kept in the app:** steps below.
- **Books in QuickBooks:** never use `/api/documents/BillPayment` (lib/pax/prompt.ts). With `qbo_api` proposals allowed (admins): read the bill (`qbo_api` GET `query` `select Id, Balance, VendorRef from Bill where DocNumber = '<ref>'`), read one existing `BillPayment` to copy QuickBooks' shape, then propose `qbo_api` POST `billpayment` (lib/pax/knowledge.ts QuickBooks recipe, docs/mcp-qbo-api.md). Otherwise tell the user to record it in QuickBooks.
- **Books in Xero or Sage:** no write path; tell the user to record it there.

## Steps (books in the app)
1. **Supplier and bank accounts, one step:**
   - `api_get` `/api/payables/suppliers` with query `search=<name>` (matches name, display name, email, code) and `fields:["id","name","currency","status"]` (app/api/payables/suppliers/route.ts).
   - `api_get` `/api/accounting/accounts` with `fields:["id","name","type","currency","status"]`; keep type `Bank`, or the `Credit Card` account the user names (app/api/accounting/[entity]/route.ts).
2. **Open bills (and credits if mentioned), one step:** `api_get` `/api/transactions/open` with query `side=vendor&partyId=<supplierId>` returns `{ id, docNumber, date, dueDate, total, open, openFx, origCurrency }`. Its `id` is the bill's ledger entry and is what `allocations[].targetId` takes; it is NOT the `ap_bills` id from `/api/payables/bills` (lib/accounting/payments.ts `openDocsForParty`, app/api/transactions/open/route.ts). Only native posted bills appear. If the user mentions a credit, also `api_get` `/api/transactions/credits` with the same query.
3. **Ask once** for what is still missing (below).
4. **Propose:** `api_write` POST `/api/documents/BillPayment` with body
   `{ date, partyType:"Vendor", partyId:<supplierId>, amount, currency, bankAccountId, paymentMethod?, reference?, memo?, allocations:[{ targetId:<open bill id>, amount }], creditApplications?:[{ sourceId, amount }] }`; `exchangeRate` when foreign (lib/accounting/documents.ts `PostDocInput`, `settlePayment`). Summary example: "Record 2,400.00 GBP paid to Northwind Ltd from Main Current Account on 16 Dec 2026 against BILL-0012 in full."

## Ask the user (once, all together)
- Date paid, if not given.
- Which account it was paid from, when more than one bank or card account could be meant.
- Which bills, when the amount fits more than one set: "2,400.00 could settle BILL-0012, or BILL-0010 and BILL-0011. Which?"
- A short payment: "Part payment leaving 300.00 open on BILL-0012, or apply the supplier's credit as well?"
- An overpayment: "Leave 150.00 on account with Northwind Ltd?"
- The exchange rate for a foreign-currency bill. Never invent one.

## Matching rules
- Use the bills the user or the remittance names (our BILL- number) or amounts that add up exactly to a set of open bills. The supplier's own invoice number is not returned by these reads, so ask the user which BILL- it is when they only quote the supplier's number (app/api/payables/bills/route.ts returns no reference; `api_get /api/search?q=<their number>` finds a ledger entry by reference, lib/search.ts).
- An allocation cannot exceed the bill's open balance in its own currency, and the payment must be in the bill's currency (lib/accounting/documents.ts `settlePayment`).
- Credits applied may not exceed the total allocated; credits cannot be combined with a foreign-currency settlement.
- Never shrink an allocation silently to fit the money: ask.
- An early-payment discount is never applied by posting (chapter 32). Ask how to book the difference (usually a supplier credit with reason `discount`, then apply it; see `supplier-credit-note`).

## Never do
- Never use the `/api/payables/bills` id as `targetId`.
- Never tell the user a payment run paid anything (known-issues #16).
- Never propose a BillPayment for a bill kept in QuickBooks or Xero through `/api/documents`.
- Never say it is recorded before Apply.

## What Apply does
Cr the bank account; Dr Accounts Payable for each allocation at the bill's own rate (plus any unallocated cash); exchange gain or loss when foreign. Creates payment (and credit) links, updates the bill's paid amount, balance and status (Unpaid / Partially Paid / Paid). A bill with a payment applied can no longer be edited or deleted until the payment is removed (lib/accounting/documents.ts `syncNativeBillPaid`, chapter 11).

## Refusals and what to tell the user
- "Cannot apply more than the open balance (x) of a document." -> lower the amount on that bill.
- "An applied document was not found or is already settled." -> already paid, another supplier's, or kept in QuickBooks/Xero.
- "This bill was raised in <CCY> — settle it with a payment entered in <CCY>." -> currency must match.
- "Applying an existing credit alongside a foreign-currency settlement isn't supported yet..." -> pay by cash only, apply the credit separately.
- "Credits applied exceed the amount being settled." / "Amount received is less than the amount being settled after credits." / "Enter an amount received."
- "Select the account it was paid from." / "Pick the party from the list to apply to specific documents."
- "The books are closed through ..." -> later date, or an admin reopens (lib/ledger.ts).

## Known gaps
- No tool reads an uploaded remittance or bank statement; the chat takes text only (lib/pax/tools.ts).
- No duplicate-payment guard; check `/api/payables/suppliers/{id}/transactions` if the user may have recorded it already.
- No bank-feed matching, no automatic discount, no reconciliation protection on later edits (known-issues #8).
- A credit-only settlement (amount 0) posts no journal entry and returns no document (lib/accounting/documents.ts); re-read the open bills to confirm.
