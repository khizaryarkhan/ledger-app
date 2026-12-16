---
id: invoice-without-order
title: Invoice for a service or one-off sale with no sales order
triggers: [invoice for services, bill the customer for work, one-off invoice, no purchase order, invoice without an order, create an invoice for, consulting invoice, cash sale, sales receipt]
chapters: [documents-and-posting, tax-currency-and-periods, parties-and-master-data, sales-orders-and-shipping, receivables-and-collections, ai-console-and-mcp]
---
# Invoice without a sales order

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Say "please review the card", never "done". The person can still correct the date, due date, reference and memo on the card (lib/pax/create-profiles.ts `DOC_FIELDS`).

**Talk in business words.** Customer and project names, item names, invoice numbers (INV-1001), account names. Write dates as 15 Dec 2026 and amounts as 12,500.00 USD. Never ids, routes, field names or JSON (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Normal shape: one lookup step, (ask once), propose. Trust the routes below (lib/pax/knowledge.ts `CHANGE_RULES`).

## Invoice or sales receipt?
Not paid yet = **Invoice** (a receivable on the Collections Board). Paid on the spot = **Sales receipt** (no receivable; needs the account the money went into). Ask if the user's words do not say.

## Where the books are
Books in QuickBooks: never use `/api/documents` (lib/pax/prompt.ts). With `qbo_api` proposals allowed (admins): read the customer and items with `qbo_api` GET `query` (`select Id, DisplayName from Customer where DisplayName like '%Acme%'`, `select Id, Name, UnitPrice from Item where Name = '...'`), then propose `qbo_api` POST `invoice` with `CustomerRef` and `Line` items in the shape of docs/mcp-qbo-api.md "Create an estimate" (lib/pax/knowledge.ts QuickBooks recipe). Otherwise tell the user to raise it in QuickBooks. Xero or Sage: raise it there.

## Steps (books in the app)
1. **One lookup step** (up to three calls):
   - Customer: `api_get` `/api/customers` with `fields:["id","name","currency","status","paymentTerms","creditLimit"]` (app/api/customers/route.ts; the duplicate check in lib/pax/knowledge.ts `ENTRY_RULES`). Lists come 100 rows at a time; with a large book page with `offset`, or use `api_get` `/api/search` with query `q=<name>` (lib/search.ts).
   - Items: `api_get` `/api/inventory/items` with `fields:["id","name","code","productType","canBeSold","unitPrice","incomeAccountId","taxRateId"]` (app/api/inventory/items/route.ts).
   - If the user gave their own invoice number: `api_get` `/api/search` with query `q=<number>` finds an invoice with that number already (lib/search.ts). Numbers are not checked for duplicates at posting (lib/accounting/numbering.ts).
2. **Only if needed, one more step:** the customer's projects (`api_get` `/api/projects` with query `customerId=<id>`, app/api/projects/route.ts); tax rates when the user names a rate the item does not carry (`/api/accounting/tax-rates`); the bank accounts for a sales receipt (`/api/accounting/accounts`, type Bank); open sales orders when the lines are stock goods (`/api/trade-documents/sales-orders`, look for this customer and their PO number).
3. **Ask once** for what is still missing (below).
4. **Propose:** `api_write` POST `/api/documents/Invoice` (or `/SalesReceipt`, adding `bankAccountId`) with body
   `{ date, partyType:"Customer", partyId, reference?:<customer's PO>, memo?, dueDate? | termsDays?, currency?, exchangeRate?, pricing?, projectId?, lines:[{ itemId, description, qty, rate, amount, taxRateId? }] }`
   (lib/pax/knowledge.ts `CHANGE_RECIPES`, lib/accounting/documents.ts `PostDocInput`). Every line needs an item; its income account comes from the item, never from you (chapter 11). Use the item's own price and tax unless the user gave others; with no due date and no terms the customer's payment terms apply (lib/accounting/documents.ts `partyPaymentTerms`). Summary example: "Invoice Acme Ltd 4 hours of Consulting at 150.00 EUR (600.00 EUR + 138.00 VAT) dated 16 Dec 2026, due 15 Jan 2027."

**Customer not found:** if a similar name exists, stop and ask whether it is that customer (lib/pax/knowledge.ts `ENTRY_RULES`). If none, ask once for the details in `CREATE_ASK_INTRO` (contact, email, phone, address, country, currency, payment terms, tax number), propose `api_write` POST `/api/parties/customers` (any user may create a customer, app/api/parties/[type]/route.ts), and propose the invoice after that card is applied.

**Item not found:** if a similar item exists, ask. Otherwise an item can be proposed with `api_write` POST `/api/inventory/items` `{ name, productType:"Service", code?, unitPrice?, incomeAccountId }`. A sellable item **must** carry an income account, and an item that can also be bought needs an expense account (or send `canBePurchased: false`), or the route refuses it (lib/accounting/account-roles-server.ts `prepareItemAccounting`, app/api/inventory/items/route.ts). Ask the user which income account; never guess one (`ENTRY_RULES`).

## Ask the user (once, all together)
- Which customer, when several match or none.
- Paid already (sales receipt, which account) or not (invoice)?
- Quantity, rate or amount for each line not given; does the price include tax, and which rate if the item has none.
- Due date or terms, when they differ from the customer's own terms.
- Project, if the customer has projects and the user did not say.
- Currency and exchange rate when not the customer's currency. Never invent a rate.
- Stock items: "These are stock items. Have they already shipped?" If yes, stop and invoice from the shipment (`invoice-from-handwritten-document` route A); a plain invoice would issue the stock a second time (known-issues #20).
- The customer is On Hold or over its credit limit: continue? (Posting does not check this.)
- A date in a closed period.

## Matching rules
- Customer and item: exact name or code beats a similar name; a similar name is a question (chapter 32).
- `amount` is the truth; check `qty × rate = amount` and lines + tax = total to the cent (`ENTRY_RULES`).
- One tax method per document: rates or codes, never both (known-issues #7).

## Never do
- Never create a customer or item that already exists under the same or a very similar name.
- Never choose an income account, tax rate or exchange rate by guessing.
- Never plain-invoice stock goods that already shipped.
- Never post to `/api/documents` when the books are in QuickBooks, Xero or Sage.

## What Apply does
- Invoice: Dr Accounts Receivable (gross, customer as name), Cr each item's income account, Cr tax; stock items also Dr cost of sales / Cr inventory at FIFO cost. A Receivables row appears (Unpaid, stage New, the reference as PO number), on the Collections Board under the customer and project (lib/accounting/documents.ts `bridgeNativeInvoice`, chapter 20).
- Sales receipt: Dr the bank account instead; no receivable, nothing on the board.

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "Choose the customer from the list - an invoice must be linked to a customer record..." | I need the customer record. |
| "Every line needs a product or service..." | Each line needs an item. |
| `"<item>" has no income account set...` | An admin sets the item's income account in Products & Services. |
| "X is set as not for sale. Turn on 'Can be sold'..." | An admin changes the item. |
| "<item> can be sold, so it needs an income account before it can be saved." | Which income account should the new item use? |
| "The books are closed through ..." | Later date, or an admin reopens. |
| "This customer's currency is EUR - transactions for them must be entered in EUR." | The customer is locked to that currency. |
| "Enable multi-currency in Settings..." / "Enter a valid exchange rate." | Needs a setting or a rate from the user. |
| A stock shortage | Not enough stock on hand. |
| "Invoice N was posted to the ledger, but could not be recorded in Receivables (...)" | It is posted; do not propose it again. |

## Known gaps
- No tool reads an uploaded order or document; the chat takes text only (lib/pax/tools.ts, app/api/pax-console/chat/route.ts).
- No duplicate-number check and no On Hold or credit-limit check at posting.
- A plain invoice cannot be linked to a sales order.
