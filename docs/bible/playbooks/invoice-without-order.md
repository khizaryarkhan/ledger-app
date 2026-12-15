---
id: invoice-without-order
title: Invoice for a service or one-off sale with no sales order
triggers: [invoice for services, bill the customer for work, one-off invoice, no purchase order, invoice without an order, create an invoice for, consulting invoice, cash sale, sales receipt]
chapters: [documents-and-posting, tax-currency-and-periods, parties-and-master-data, sales-orders-and-shipping, receivables-and-collections, ai-console-and-mcp]
---
# Invoice without a sales order

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** The agent gathers, checks, asks and drafts; a person applies the card. Today the console cannot propose any document (`/api/documents/*` is not in `PROPOSABLE`) and cannot read a file (lib/pax/policy.ts, docs/bible/chapters/72-ai-console-and-mcp.md). Steps marked "needs new tool" do not exist yet.

## Goal
Create one correct native Invoice (or Sales Receipt if already paid) for a service or one-off sale that has no sales order, from typed instructions or a document, without guessing any account, tax or customer.

## What the user gives us
Typed text, or a file (see invoice-from-handwritten-document for extraction and handwriting rules). Fields:
- **Required:** customer (a real customer record: a typed name is refused) (lib/accounting/documents.ts "Choose the customer from the list"); date `YYYY-MM-DD`; at least one line with an item and an amount (every sales line must name an item; the account is derived from the item, never from the request) (chapter 11).
- **Strongly advised:** the customer's PO or reference, quantity and unit price per line, due date or terms, tax rate and whether prices include tax.
- **Optional:** project (must belong to the customer), memo, our own invoice number, currency, class/location.
- Handwriting: confirm quantities, prices, dates and the customer name every time; check qty x price = amount and the printed totals.

## Steps
1. **Confirm there really is no order.** today: `GET /api/trade-documents/sales-orders` (rows have `partyLabel`, `partyRef`, `status`); look for the customer and the customer's PO number. Any hit: stop and use playbook invoice-from-handwritten-document, because shipping and invoicing against an order is the supported route (chapter 31). needs new tool: `find_sales_orders` (the list gives a customer name, not an id).
2. **Find the customer.** today: `GET /api/parties/customers`, `GET /api/search?q=`; procedure in chapter 32. needs new tool: `find_customer`. Read `GET /api/customers/{id}` for `status`, `creditLimit`, `currency`, `paymentTerms`.
3. **Find the item for each line.** today: `GET /api/inventory/items` (items with kind, can-be-sold flag, default prices) and `GET /api/accounting/items` (income account, tax rate). Match by exact code or name, case and spacing ignored; a description that only resembles an item is a question, never a match (chapter 32). If no item exists, tell the user to add it in Products & Services; creating an item is not proposable (item create is not in `PROPOSABLE`) and needs an income account (lib/accounting/account-roles-server.ts via chapter 11).
4. **Tax.** today: `GET /api/accounting/tax-rates` and `GET /api/accounting/tax-codes`. Use what the org's existing documents and the item's default (`taxRateId`) use; one method per document (chapter 12, known-issues #7).
5. **Dates and terms.** Due date = explicit `dueDate`, else date + `termsDays`, else the customer's own terms, else none (chapter 11). today: `GET /api/period-close` returns `bookCloseDate`.
6. **Duplicate check** by customer + number, and by customer + date + total. today (partial): `GET /api/customers/{id}/transactions`; `analyze` receivables with `number` sees open invoices only (lib/pax/tools.ts). needs new tool: `find_invoices`.
7. **Ask** open questions in one message (below).
8. **Draft.** needs new tool: `draft_document` (input: type `Invoice` or `SalesReceipt`, the fields below; output: a stored proposal; posts nothing).
9. **Apply** (the person's click): `POST /api/documents/Invoice` (or `/SalesReceipt`) with body
   `{ date, partyType:"Customer", partyId, reference?, memo?, docNumber?, termsDays? | dueDate?, currency?, exchangeRate?, pricing?:"exclusive"|"inclusive", projectId?, lines:[{ itemId, description?, qty?, rate?, amount, taxRateId? | taxCodeId?, classId?, locationId? }] }`. Sales Receipt adds `bankAccountId` (deposit-to) and needs no customer. (app/api/documents/[type]/route.ts, lib/accounting/documents.ts `PostDocInput`)
10. **Attach the source file** (needs new tool `attach_source_document`; route `POST /api/documents/attachments` needs a Blob URL) (app/api/documents/attachments/route.ts).

## Matching rules
- Customer and item: exact evidence (code, tax number, email, part number) beats a name; fuzzy is a candidate only (chapter 32).
- `amount` is the truth; qty and rate are informational for service items. For a stocked item, `qty` drives stock (below) (chapter 11).
- Quantity unit: if the paper unit is a pack, ask; for non-order documents `qty` is taken in the item's base unit unless `unitsPerOrderUnit` is sent (chapter 11, lib/accounting/documents.ts `baseQtyOfLine`).
- Totals tolerance: the draft's net, tax and total must equal the paper's to the cent; otherwise stop and ask.

## Ask the user when
1. **Customer matches several or none.** "Which customer?" list code, name, email, currency; option "create it first".
2. **The item is stocked.** A plain Invoice of a tracked (stock) item issues stock from FIFO lots and books cost of sales itself, and refuses if stock is short (chapter 11). Ask: "These lines are stock items. Were they shipped on a shipment already?" If yes, stop: invoice from the shipment instead (invoice-from-handwritten-document). If no, ask "invoice them now and let the system relieve stock?".
3. **Tax.** "Does the printed price include tax? Which rate?" `pricing:"inclusive"` only when confirmed (chapter 12).
4. **Paid already?** "Was this paid on the spot?" Yes: Sales Receipt with the deposit-to account (no receivable is created). No: Invoice.
5. **Currency/rate** if not the customer's currency or home; never invent a rate (chapter 12).
6. **Number.** Keep the paper's number or use the next? Not checked for duplicates (lib/accounting/numbering.ts).
7. **Terms/due date** differ from the customer's stored terms.
8. **Project** if the customer has projects.
9. **Customer On Hold or over credit limit** (nothing blocks it at posting).
10. **Closed period**: date after the lock, or ask an admin to reopen.

## Checks before drafting
- Duplicate (step 6); period lock (step 5); customer status/limit/currency lock (step 2); item "Can be sold" on and has an income account (else refused by name: lib/accounting/documents.ts lines 324, 848); tax method; stock availability for stock items (today: `GET /api/inventory/reports` stock status); multi-currency enabled for a foreign invoice (`GET /api/org/settings`); no order exists (step 1); the invoice would not duplicate a shipment already recorded for the same goods.

## The draft the person reviews
Original document beside: customer (code, status), date, due date and how derived, number, reference, currency, pricing mode; lines (paper text | item | qty | unit price | tax | amount); paper vs draft totals and difference; "stock will be issued" warning for stock lines. Highlight: fuzzy matches, low-confidence fields, differences from paper, closed period, On Hold, possible duplicate, "no order found".

## What posting does
- Invoice: Cr income account of each item (net), Cr tax, Dr Accounts Receivable (gross, customer as name). Stock lines also Dr cost of goods sold / Cr inventory at FIFO cost (lib/accounting/documents.ts).
- Creates an `invoices` row (Unpaid, stage `New`, `po_number` = reference, due date) linked by `journal_entry_id`: it appears on the Collections Board under the customer (and project) and ages from the due date (`bridgeNativeInvoice`, chapter 20).
- Sales Receipt: Cr income, Cr tax, Dr the deposit account; no receivable, nothing on the board.
- No sales order is touched; no link to any order exists for a plain invoice (chapter 31).
- Audit event `document_created`. Editing or deleting is allowed until a payment or credit is applied (chapter 11).

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "Choose the customer from the list - an invoice must be linked to a customer record..." | Pick or create the customer record. |
| "Every line needs a product or service - this document can no longer post to a Chart of Accounts line directly." | Each line needs an item; I will find or you add one. |
| `"<item>" has no income account set - add one in Products & Services...` | An admin fixes the item. |
| "X is set as not for sale. Turn on 'Can be sold'..." | Item flag. |
| "The books are closed through ..." | Date is locked. |
| "This customer's currency is EUR - transactions for them must be entered in EUR." | Locked currency. |
| "Enable multi-currency in Settings..." / "Enter a valid exchange rate." | Needs setup or a rate from the user. |
| Stock shortage message from the issue plan | Not enough stock on hand; record receipts first or change the line. |
| "Invoice N was posted to the ledger, but could not be recorded in Receivables (...)" | Entry exists; do not repost; reconcile check `ar_posted_unbridged`. |

## Not possible today
No file input, no draft-document tool, no `find_invoices`, no duplicate-number check, no customer hold or credit-limit check, no item creation by the agent (docs/bible/known-issues.md "What is not built", chapter 72). A plain invoice cannot be linked to an order. Tax codes and flat rates cannot be mixed on one document (known-issues #7).
