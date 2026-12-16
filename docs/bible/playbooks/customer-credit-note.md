---
id: customer-credit-note
title: Customer credit note or refund, and applying it to invoices
triggers: [credit note, issue a credit, customer returned goods, refund the customer, price adjustment, short delivery credit, wrong item credit, apply the credit to the invoice, write off a billing error]
chapters: [documents-and-posting, receivables-and-collections, tax-currency-and-periods, parties-and-master-data, ai-console-and-mcp]
---
# Customer credit note / refund receipt

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Say "please review the card", never "done".

**Talk in business words.** Customer name, invoice and credit numbers (INV-1007, CN-0004), item names, the reason in words ("damaged goods"), amounts with currency. Never ids, reason codes, routes or field names Write dates as 15 Dec 2026 and amounts as 12,500.00 USD (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Normal shape: find the invoice, read its lines, (ask once), propose; applying the credit is a second card.

## Credit note or refund?
- **Credit note** (`CreditNote`): reduces what the customer owes. It is NOT applied to any invoice by posting; the board keeps showing the invoice as owed until it is applied (chapter 11, chapter 20).
- **Refund receipt** (`RefundReceipt`): money paid back, from a bank account you name.

## Where the books are
Books in QuickBooks: never use `/api/documents` (lib/pax/prompt.ts). With `qbo_api` proposals allowed (admins), read the invoice and one existing `CreditMemo` to copy QuickBooks' shape and propose `qbo_api` POST `creditmemo` (lib/pax/knowledge.ts QuickBooks recipe); otherwise tell the user to raise it in QuickBooks. Xero or Sage: raise it there. Collections notes on the invoice (`record-promise-or-dispute`) still work.

## Steps (books in the app)
1. **Find the original invoice:** `analyze` `{ dataset:"receivables", filters:{ number:"INV-1007" }, withRows:true }` gives `customerId`, `currency`, `openBalance` and `entryId` (lib/pax/analysis.ts). A paid invoice is not open and will not appear: then `api_get` `/api/search` with query `q=INV-1007`; the "Transactions" group row's `id` is the invoice's ledger entry (lib/search.ts). No invoice named: search the customer by name the same way.
2. **Read its lines:** `api_get` `/api/documents/Invoice/{entryId}` returns the invoice as it was entered: lines with `itemId`, `description`, `qty`, `rate`, `amount`, `taxRateId` or `taxCodeId` (app/api/documents/[type]/[id]/route.ts, lib/accounting/documents.ts `documentPayload`). For a refund, in the same step read `/api/accounting/accounts` with `fields:["id","name","type"]` for the bank account.
3. **Ask once** for what is still missing (below).
4. **Propose:** `api_write` POST `/api/documents/CreditNote` (or `/RefundReceipt`, adding `bankAccountId`) with body
   `{ date, partyType:"Customer", partyId:<customerId>, reasonCode, goodsReturned, reference?, memo:"Credit against INV-1007", currency, pricing?, lines:[{ itemId, description, qty, rate, amount, taxRateId | taxCodeId }] }`
   Copy item, rate and tax from the invoice's lines; change only the quantity or amount being credited (lib/pax/knowledge.ts `CHANGE_RECIPES`: sales documents need an item on every line, a credit needs a reason). `reasonCode` is one of `price_adjustment, goods_returned, damaged, wrong_item, short_delivery, billing_error, discount, goodwill, other` (lib/accounting/entry-reasons.ts `CREDIT_REASONS`; required by app/api/documents/[type]/route.ts). Always send `partyId`.
5. **Apply it to the invoice** (second card, only if the user wants it, after the credit is applied): `api_get` `/api/transactions/credits` with query `side=customer&partyId=<customerId>` for the credit's id, then propose POST `/api/documents/Payment` with `amount: 0`, `allocations:[{ targetId:<invoice entryId>, amount }]`, `creditApplications:[{ sourceId:<credit id>, amount }]` (lib/accounting/documents.ts `settlePayment`).

## Ask the user (once, all together)
- Why the credit is given, if not said. Offer the reasons in words.
- Did the goods come back into stock? Yes: stock returns to the lots it was sold from and cost of sales is reversed. No: a price credit, nothing moves (chapter 11).
- Credit note or refund, and for a refund the bank account by name.
- Which lines and how much, when the user did not say ("all of line 2, 3 of the 10 boxes?").
- Apply it to INV-1007 now, or leave it unapplied?

## Matching rules
- Credit lines mirror the invoice's item, unit price and tax unless the user says otherwise; show any difference.
- Do not credit more than was invoiced for that item. The system does not check this, except that returned stock cannot exceed what was sold to this customer from tracked lots (lib/inventory/valuation.ts).
- Applying: not more than the invoice's open balance or the credit's remaining amount; not combined with a foreign-currency settlement (lib/accounting/documents.ts `settlePayment`).

## Never do
- Never choose a reason the user did not give.
- Never tick goods returned unless the goods came back.
- Never apply the credit to an invoice the user did not name.
- Never post to `/api/documents` when the books are in QuickBooks, Xero or Sage.

## What Apply does
- Credit note: Dr income (or sales returns for a returned stocked item), Dr tax, Cr Accounts Receivable for the gross with the customer as name; returned stock goes back into the original lots at their current cost (chapter 11). Numbered CN-.
- Refund receipt: Dr income or returns, Dr tax, Cr the bank account. Numbered RFD-.
- The credit appears on no invoice until applied.

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "Choose why this credit is being given." / "Unknown reason." | Which reason? |
| "Select a customer." / "Choose the customer from the list - returned goods go back into ... the lots that party's transactions moved." | I need the customer record. |
| "Select the account to refund from." | Which bank account? |
| "<item>: only N was sold to this customer from tracked stock..." | More is returned than was sold; make it a price credit instead. |
| "Every line needs a product or service..." | Each line needs an item. |
| "Cannot apply more than the open balance (X) of a document." / "Cannot apply more than a credit's remaining amount (X)." | Lower the amount. |
| "The books are closed through ..." | Later date, or an admin reopens. |

## Known gaps
- No tool reads an uploaded credit request or return note; the chat takes text only (lib/pax/tools.ts).
- A credit has no link to the invoice it corrects until it is applied.
- A credit-only application (amount 0) posts no entry and may not refresh the invoice's paid status on the board (known-issues #21): after it is applied, tell the user to check the invoice.
