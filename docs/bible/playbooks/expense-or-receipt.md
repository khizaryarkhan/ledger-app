---
id: expense-or-receipt
title: Record an expense or till receipt that was paid at the time (Expense)
triggers: ["record this receipt", "I paid for this by card", "petty cash expense", "fuel receipt", "paid on the spot", "expense claim receipt", "bank debit for <supplier>"]
chapters: [11-documents-and-posting, 12-tax-currency-and-periods, 30-purchasing-and-payables, 32-parties-and-master-data, 40-inventory-and-costing, 72-ai-console-and-mcp]
---
# Record an expense or receipt paid at the time (Expense)

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Say "please review the card", never "done".

**Talk in business words.** Supplier or shop name, account names ("Motor fuel", "Company Visa"), receipt number, amounts with currency. Never ids, routes, field names or JSON Write dates as 15 Dec 2026 and amounts as 12,500.00 USD (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Normal shape: one lookup step, (ask once), propose.

## Expense or bill?
Paid at the time (card, cash, bank debit) = **Expense**: Dr cost, Cr the paying account, nothing to pay later. Still to be paid = **Bill**: use `bill-from-uploaded-document`. If the user's words do not say which, ask (chapter 11 "Expense").

## Where the books are
Books in QuickBooks: never use `/api/documents` (lib/pax/prompt.ts). With `qbo_api` proposals allowed (admins), read one existing `Purchase` to copy QuickBooks' shape and propose `qbo_api` POST `purchase` (lib/pax/knowledge.ts QuickBooks recipe); otherwise tell the user to enter it in QuickBooks. Books in Xero or Sage: tell the user to enter it there.

## Steps (books in the app)
1. **One lookup step** (up to three calls):
   - `api_get` `/api/accounting/accounts` with `fields:["id","name","type","code","status"]`: the paying account (type `Bank` or `Credit Card`) and the expense account (type `Expense`, `Cost of Goods Sold` or `Other Expense`) both come from this one list (app/api/accounting/[entity]/route.ts).
   - `api_get` `/api/search` with query `q=<shop or supplier name>`: finds an existing supplier, and with the receipt number as `q` finds a ledger entry already carrying that reference (lib/search.ts). This is the duplicate check.
   - Only if the receipt shows tax: `api_get` `/api/accounting/tax-rates` with `fields:["id","name","rate"]` (app/api/accounting/[entity]/route.ts).
2. **Ask once** for what is still missing (below).
3. **Propose:** `api_write` POST `/api/documents/Expense` with body
   `{ date, bankAccountId:<paying account>, partyType:"Vendor", partyId?:<supplier id> | partyLabel?:"<shop name>", reference?:<receipt no.>, memo?, pricing?:"inclusive", currency?, exchangeRate?, lines:[{ accountId, description, amount, taxRateId? }] }`
   (lib/accounting/documents.ts `PostDocInput`, `DocLineInput`; lib/pax/knowledge.ts `CHANGE_RECIPES`). A one-off shop with no supplier record is fine as `partyLabel`. Do not create a supplier unasked (suppliers are admin-only: app/api/parties/[type]/route.ts).
   Summary example: "Record a 64.80 EUR fuel receipt from Circle K on 15 Dec 2026, paid by Company Visa, to Motor fuel."

## Ask the user (once, all together)
- Was it paid already, if unclear (Expense or Bill)?
- Which account paid it, when more than one bank or card account could be meant.
- Which expense account, unless the user named one or there is exactly one obvious match. Offer two or three likely names; never choose silently.
- Does the printed price include tax, and which rate, when the receipt shows tax.
- Date, total or receipt number if the user did not give them. An unreadable total is a question, never an estimate.
- A possible duplicate found in step 1: "There is already an entry with reference 4471 on 15 Dec 2026. Is this the same receipt?"

## Matching rules
- Paying account: an exact name or the card's last digits the user gave. Never pick between two cards.
- Supplier: an exact match from search; a near name is a question. A label is an acceptable outcome.
- Totals: line amounts (plus tax, unless `pricing:"inclusive"`) must equal the amount paid to the cent.

## Never do
- Never invent an expense account, a tax rate or an exchange rate.
- Never put a stocked item on an Expense without asking: it debits inventory and creates a stock lot (chapter 11, known-issues #3).
- Never book a personal or non-business receipt without asking.
- Never post to `/api/documents` when the books are in QuickBooks, Xero or Sage.

## What Apply does
Dr the expense account (or inventory for a stocked item), Dr input tax, Cr the paying account for the gross amount. No payable and no Payables row; numbered EXP- (chapter 11 "Expense", lib/accounting/documents.ts).

## Refusals and what to tell the user
- "Select the account it was paid from." -> which bank or card account?
- "Add at least one line with an account and amount." -> each line needs an account.
- A sourcing refusal naming an item -> that item is not purchasable, or not linked to this supplier (lib/inventory/sourcing-server.ts).
- "The books are closed through ..." -> later date, or an admin reopens (lib/ledger.ts).
- "Enable multi-currency..." / "Enter a valid exchange rate." / supplier locked to another currency -> needs a setting or a rate from the user.

## Known gaps
- No tool reads a receipt photo or PDF; the chat takes text only (lib/pax/tools.ts, app/api/pax-console/chat/route.ts). Ask the user to type the date, shop, total, tax and receipt number.
- The receipt image cannot be attached from the console: file uploads happen in the browser (`blob-token` is not proposable, lib/pax/policy.ts `NOT_PROPOSABLE`). Tell the user to attach it on the document's page.
- No duplicate guard at posting (known-issues #5); the search in step 1 is the only check.
- Employee expense claims (reimbursing a person) have no document of their own: ask the accountant how to book them.
