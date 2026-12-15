---
id: invoice-from-handwritten-document
title: Invoice from a handwritten or printed document, checked against the customer's sales order
triggers: [invoice this, here is the invoice, I have a handwritten invoice, enter this invoice, create the invoice from this photo, invoice against the customer's order, bill this delivery, book this invoice for the customer]
chapters: [documents-and-posting, sales-orders-and-shipping, parties-and-master-data, tax-currency-and-periods, receivables-and-collections, ai-console-and-mcp]
---
# Invoice from a handwritten or printed document

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** The agent reads, matches, asks and drafts. A person presses Apply on a card. If the agent has no card for a step, it tells the user which screen does it and stops.

**Status of this playbook.** Most steps need tools that do not exist yet (marked "needs new tool"). Today PAX Console takes text only, cannot read a file, and cannot propose any document (the chat route has no file field; `/api/documents/*` is not in `PROPOSABLE`) (docs/bible/chapters/72-ai-console-and-mcp.md, lib/pax/policy.ts). This file is the procedure and the tool spec.

## Goal
Turn a photo, scan or PDF of a customer invoice (handwritten or printed) into one correct native Invoice, after checking it against what the customer ordered and what was shipped, asking a question whenever the paper and the system disagree.

## What there is NOT in this system (read first)
- There is **no "standing sales order" status**. A sales order (SO) stays `Open`; progress lives in line counters: ordered `ordered_base_qty`, shipped `received_qty`, invoiced `billed_qty`, all in BASE units (lib/inventory/shipping.ts, db/schema.ts `trade_document_lines`, docs/bible/known-issues.md #13). If the user says "standing order", ask whether they mean (a) one SO shipped in several parts, or (b) a repeating invoice (`recurring_templates`) (chapter 31).
- An SO is **never converted** to an invoice; it is shipped, then invoiced from the shipments (chapter 31, lib/accounting/trade-documents.ts `convertTradeDoc`).
- "Check the invoice against the sales order" therefore means these four checks, in this order: (1) same customer and same customer PO number (`trade_documents.party_ref`); (2) same items and quantities, in base units; (3) quantity being invoiced is not more than shipped minus already invoiced; (4) price and tax agree with the order's `rate` and with the shipment line's `sale_rate` (db/schema.ts `trade_document_lines`, `shipment_lines`).

## What the user gives us
File: JPG/PNG/HEIC photo, scanned PDF or text PDF. (Attachments allow PDF, PNG, JPEG, WebP, HEIC, max 25 MB: lib/document-attachments.ts via chapter 11.) Fields to read:

| Field | Required | Handwriting: usually unclear, always confirm |
|---|---|---|
| Customer name or code | yes (an invoice needs a customer record) (lib/accounting/documents.ts line 392) | the name when abbreviated; ask even when one match is found if the match is fuzzy |
| Customer's own PO / order number | strongly advised; the key to the SO | digits 1/7, 0/6, 5/S; read it back to the user |
| Invoice date | yes | day/month order; confirm any date that could read two ways |
| Our invoice number written on the paper | optional | if present, it is stored verbatim and NOT checked for duplicates (lib/accounting/numbering.ts `resolveDocNumber`) |
| Per line: description or item code, qty, unit (pcs, cartons), unit price, line amount | yes | quantities and prices: always confirm; check qty x price = amount |
| Tax: rate or amount, "tax included" or not | if tax applies | whether the printed prices include tax |
| Subtotal, tax, grand total | yes (used as the control total) | totals are the best check on misread digits |
| Currency, payment terms / due date | optional | default currency and terms come from the customer record |
| Delivery note / challan number, delivery date | optional | helps find the shipment |
| Signature / "received" stamp | optional | evidence the goods were delivered |

Never guess an illegible field. Quote the crop ("I read the quantity on line 2 as 24 or 21") and ask.

## Steps
Notation: "today:" = a route that exists and the console can call with `api_get` (GET only). "needs new tool:" = does not exist.

1. **Extract** the fields above. needs new tool: `read_uploaded_document` (input: file id; output: fields with a per-field confidence and the image region). The chat route has no file input today (chapter 72).
2. **Is it really an invoice?** A handwritten page may be a delivery note or a quotation. Ask (see "Ask the user when" #1).
3. **Find the customer.** today: `GET /api/parties/customers` (list) or `GET /api/search?q=` (route list in docs/bible/generated/routes.md); apply the matching procedure in chapter 32 ("Finding the right party"). needs new tool: `find_customer` (input: name, code, email, tax no.; output: candidates with id, code, status, currency, payment terms, credit limit, whether a synced duplicate exists). Customers have no name-duplicate guard, so more than one hit is normal (chapter 32).
4. **Customer status.** today: `GET /api/customers/{id}` returns `status`, `creditLimit`, `currency`, `paymentTerms`. Posting does NOT check On Hold or credit limit (no such check in lib/accounting/documents.ts, trade-documents.ts or shipping.ts), so the agent must raise it itself.
5. **Duplicate check.** The paper's invoice number may already be in the books. today (partial): `analyze` dataset `receivables` with filter `number` finds OPEN invoices only; `GET /api/customers/{id}/transactions` lists the customer's transactions including paid ones (lib/pax/tools.ts, app/api/customers/[id]/transactions/route.ts). needs new tool: `find_invoices` (input: customer id, number, date range, amount; output: matches including paid). Also match on customer + date + total, since many handwritten invoices carry no number.
6. **Find the sales order(s).**
   - today (weak): `GET /api/trade-documents/sales-orders` returns every SO with `id, docNumber, partyLabel (a name, not a customer id), issueDate, status, partyRef, netTotal, lineCount`. Its `invoicedNet`, `remainingNet` and `pct` come from `invoiced_amount`, which shipment invoicing never advances for an SO, so they read "nothing invoiced" even when it is (lib/accounting/trade-documents.ts `listTradeDocs`, lib/inventory/shipping.ts `invoiceFromShipments` advances only `billed_qty`). Ignore them.
   - today (weak): `GET /api/trade-documents/sales-orders/{id}/lines` returns line `id, description, amount, orderedBaseQty, receivedQty, closed, taxRateId`. It does NOT return the item, the order unit, `unitsPerOrderUnit`, `qty`, `rate` or `billedQty` (lib/accounting/trade-documents.ts `tradeDocLines`). So price and invoiced-so-far cannot be checked today.
   - needs new tool: `find_sales_orders` (input: customer id, partyRef, doc number, status, only-with-uninvoiced-shipped; output: id, docNumber, partyRef, partyId, projectId, currency, issue date, delivery address, and per line: line id, item id and name, order unit, unitsPerOrderUnit, qty, rate, taxRateId, orderedBaseQty, shippedBase, invoicedBase, uninvoicedShippedBase, closed).
7. **Find the shipments** that delivered those lines. today (weak): `GET /api/inventory/shipping` (200 newest; `customerId, shipmentNo, shipmentDate, saleTotal, invoicedAmount, open`; needs the `manufacturing` module) then `GET /api/inventory/shipping/{id}` per shipment for lines (`soId, soLineId, qtyBase, invoicedQty, saleRate, taxRateId`) (app/api/inventory/shipping/route.ts, [id]/route.ts). The list has no SO reference, so finding "the shipments of this SO" means reading each. needs new tool: `find_shipments` (input: sales order id or customer id; output: shipments with lines and uninvoiced quantity).
8. **Compare** (see Matching rules) and build the discrepancy list.
9. **Ask** every open question in one message (see below). Do not draft while a blocking question is open.
10. **Draft.** needs new tool: `draft_invoice` (input: the resolved fields and the chosen route A, B or C below, plus the file id; output: a stored proposal, with the expiry used by `pax_pending_actions`). It posts nothing. The card shows the draft next to the image (see "The draft the person reviews").
11. **Apply** (the person's click). The server replays the stored request as that person: route A `POST /api/inventory/shipping/invoice` (admins only), routes B/C `POST /api/documents/Invoice` (lib/inventory/shipping.ts, app/api/inventory/shipping/invoice/route.ts, app/api/documents/[type]/route.ts). Needs the proposal pipeline widened (the allowlist in lib/pax/policy.ts has neither route).
12. **Attach the source image** to the new invoice: `POST /api/documents/attachments { docType:"ledger", docId:<entry id>, filename, contentType, sizeBytes, blobUrl }` where `blobUrl` must be a Vercel Blob URL (app/api/documents/attachments/route.ts). needs new tool: `attach_source_document` (the agent has no way to put a chat file into Blob storage today).
13. **Tell the user** the invoice number, the total, and that it is now on the Collections Board, with the exact document numbers shown by the server.

### The three routes for step 10
- **A. Invoice from shipments** (the normal route when the goods shipped against the SO): `POST /api/inventory/shipping/invoice { shipmentIds[], invoiceDate, dueDate?, reference?, memo? }`. It bills every un-invoiced base unit on the chosen shipments at each shipment line's `sale_rate`, with no quantity or price override (lib/inventory/shipping.ts `invoiceFromShipments`). Use it only when the paper's quantities and prices equal the uninvoiced shipped quantities and shipment rates. If they differ, do not post A: ask.
  - needs new tool: `draft_invoice_from_shipments` with per-line quantity caps (partial invoicing of a shipment) and a price/tax override that is recorded, or a fix that lets `sale_rate` be corrected on a posted shipment (PATCH only edits carrier, tracking, delivered date) (app/api/inventory/shipping/[id]/route.ts).
- **B. Plain Invoice for services or non-stock lines** that no shipment can carry (a service cannot be shipped: "only tracked items ship from stock") (lib/inventory/shipping.ts). `POST /api/documents/Invoice` with `partyType:"Customer"`, `partyId`, `date`, `reference`, `termsDays`/`dueDate`, `lines[{itemId, qty, rate, amount, taxRateId|taxCodeId}]`. This does not advance the SO's `billed_qty`; the SO will look un-invoiced forever for those lines (no link from a plain invoice to an SO line exists: `DocLineInput` has no SO field) (lib/accounting/documents.ts). Say so to the user.
- **C. Plain Invoice for stocked goods with no shipment** (goods left but nobody recorded a shipment). A plain Invoice of a tracked item issues stock from FIFO lots and books cost of sales itself (chapter 11). If a shipment is later recorded for the same goods, stock is relieved twice. Never choose C silently. Ask whether the goods will be recorded on a shipment; the cleaner path is to record the shipment first (screen: `/supply-chain/shipping`; `POST /api/inventory/shipping` is not proposable today) and then use A.
- **Never** post a plain Invoice for goods that already have a shipment (it would issue stock and book cost of sales a second time; only `costedAtShipment` prevents that and only the shipment path sets it) (lib/accounting/documents.ts `DocLineInput.costedAtShipment`).

## Matching rules
1. **Customer.** Exact match on code, tax number, or email beats a name match; a name match alone (even case/legal-suffix-insensitive) is a candidate, never a decision (chapter 32). If a synced and a native copy of the customer both exist, prefer the one with recent invoices of the same kind and say so.
2. **Sales order.** Key = customer id + `party_ref` equals the paper's PO number, compared trimmed and case-insensitively (the same rule the EDI path uses: lib/edi/inbound-order-server.ts). Manual SO creation does not stop two SOs with one PO number (chapter 31), so:
   - 1 match: use it, and still show it to the person.
   - 0 matches: see Ask #4. Do not invent an order.
   - 2+ matches: ask which (show SO number, date, remaining quantity).
   - Paper has no PO number: list that customer's SOs that have shipped-but-uninvoiced quantity. Exactly one candidate: propose it and ask for confirmation. More than one: ask.
3. **Lines.** Match each paper line to an SO line by item, in this order of evidence: the customer's part number on the SO's item (`GET /api/inventory/customer-part-numbers`, lib/inventory/part-numbers.ts), our item code or name (exact, case/space-insensitive), then a description the user confirms. A fuzzy description match is never accepted silently (chapter 32). One paper line to several SO lines (same item twice) or several paper lines to one SO line: ask.
4. **Units.** Convert the paper quantity to base units: paper qty x the SO line's `units_per_order_unit` (a carton line of 10 with 24 per carton is 240 base) (chapter 31). If the paper unit is not the SO's order unit, ask.
5. **Quantity.** Per SO line compute `uninvoiced shipped = sum(shipment_line.qty_base - invoiced_qty)`. Paper qty within 0 (exact) of it: route A is possible. Paper qty below it: A cannot do it today (no per-line cap); ask. Paper qty above it: the excess has no shipment behind it: Ask #6. Tolerance: none. Quantities are compared at the precision they are stored (6 decimals, `QTY_EPSILON` 1e-6); do not round a handwritten 24 to match a 23.9.
6. **Price.** Compare the paper's unit price with (a) the SO line `rate` converted to per-base-unit, and (b) the shipment line `sale_rate`. Route A bills (b). `postShipment` set (b) from the value sent at shipment time, else the item's list price, and never read the SO's rate (lib/inventory/shipping.ts). So (a) and (b) can differ without any warning. Tolerance: exact to the stored 6 decimals; any difference is shown and asked (Ask #7).
7. **Tax.** Route A uses only the shipment line's `taxRateId` (often empty), with exclusive pricing (lib/inventory/shipping.ts). If the paper shows tax and the shipment lines carry none, route A understates the invoice: ask. Never put a tax rate and a tax code on one document (unsupported mix) (docs/bible/known-issues.md #7).
8. **Totals.** After matching, recompute the invoice net, tax and total from the draft and compare to the paper's printed totals, to the cent. A difference means a misread digit, a different price, or different tax: stop and ask.

## Ask the user when
Ask all open questions in ONE message, each with the exact options. Look first; never ask what a read answers (chapter 72).
1. **The page type is unclear.** "Is this the invoice you issued, or a delivery note / quotation?" Options: invoice; delivery note (then the shipment must be recorded first: I cannot do that yet, here is the screen); quotation (not an invoice).
2. **Several customer candidates or none.** "Which customer is this?" list code, name, email, currency; option "none of these: create a new customer" (done in the customer drawer, not by me).
3. **Customer is On Hold, over its credit limit (open balance + this invoice > `creditLimit`), or inactive.** "Customer X is On Hold. Continue anyway, or stop?" (No automatic block exists.)
4. **PO number matches no sales order.** Options: (a) the PO number was misread (show open SOs of this customer), (b) there is no order, treat it as a sale without an order (playbook invoice-without-order), (c) the order is under another customer.
5. **Several sales orders match.** "PO X appears on SO-0012 (3 Mar) and SO-0019 (9 Mar). Which?"
6. **Paper quantity exceeds what shipped, or nothing shipped.** Options: (a) invoice only what shipped (route A; the paper will differ), (b) I will tell you to record the shipment first, then I invoice from it, (c) invoice the full paper quantity as a plain invoice and the system will issue stock itself (warn: only if the goods will never be shipped on a separate shipment and stock is on hand; refused if stock is short) (chapter 11).
7. **Price differs.** "Paper says 12.50 per carton, the order says 12.00, the shipment says 11.80. Which is right?" Whatever the answer, route A cannot change the shipment's rate today: say so and offer the plain-invoice route B/C only if no shipment exists for those goods.
8. **Tax unclear.** "Does the printed price include tax? Which tax rate?" (`pricing: "inclusive"` only when confirmed) (chapter 12).
9. **Currency differs from the customer's locked currency, or foreign without a rate.** "Customer is locked to EUR but the paper is USD." Never invent a rate (chapter 12).
10. **Date.** Invoice date unreadable, or in a closed period (see Checks). "Date it after the lock (date), or ask an admin to reopen?"
11. **Number.** "The paper shows invoice no. 1043. Keep it, or use the next system number?" (Duplicates are not checked by the system.)
12. **A line is short-shipped or over-shipped relative to the order, and the order will not be completed.** "Close the rest of the order?" The agent cannot close an SO line (no route); name the screen.

## Checks before drafting
Every check must be done by a tool call, not from memory.
- **Duplicate invoice** for the same customer by number, and by date + total (step 5). Number is not unique in the system (db/schema.ts `invoices.invoice_number`: "display only, not unique").
- **Period lock.** today: `GET /api/period-close` returns `bookCloseDate`. A date on or before it is refused at posting ("The books are closed through ...") (lib/ledger.ts `postJournalEntry`).
- **Customer** status, credit limit, currency lock, payment terms (step 4). Terms apply when no due date is given (lib/accounting/documents.ts `postDocument` default terms).
- **Item** "Can be sold" is on and the item has an income account, else refused by name (lib/accounting/documents.ts lines 324 and 848). today: `GET /api/inventory/items`.
- **Already invoiced:** shipped minus invoiced per line (step 7). Route A also refuses when nothing is left ("These shipments are already fully invoiced.").
- **Over-invoicing vs shipped:** route A cannot exceed shipped; routes B/C have no check against the SO or shipments at all. The SO also allows over-shipping (no server cap) (chapter 31), so "shipped > ordered" can occur: show it.
- **Tax** method (rates or codes, one only) and pricing mode (above).
- **Currency / multi-currency enabled / rate** (chapter 12). Route A reuses the shipments' currency and rate and refuses mixed currencies or customers.
- **Project:** the SO may carry a project; route A does not pass it to the invoice (no `projectId` in the call), so the invoice will have no project (lib/inventory/shipping.ts). Tell the user; a plain invoice (B/C) can carry `projectId` (a project must belong to the customer: chapter 31).
- **Delivery address** has no effect on the invoice.

## The draft the person reviews
Side by side: the uploaded image (zoomable) on the left, the draft on the right, with each extracted field linked to its image region.
- Header: customer (code, name, status), customer PO number, invoice date, due date and how derived (explicit, terms days, or customer terms), our number (own or system), currency, pricing mode, route (A/B/C) in plain words, linked SO number and shipment numbers.
- Lines: paper text | matched item | SO line | paper qty and unit | base qty | uninvoiced shipped | price paper / SO / shipment | tax | amount.
- Totals: paper net/tax/total vs draft net/tax/total vs difference.
- **Highlight** (colour is for exceptions only): customer fuzzy-matched; any quantity or price difference; shipped < paper qty; tax missing; closed period; customer On Hold; a number that may duplicate; any field read with low confidence; any step the agent could not do (no project carried, SO counters will not move).
- Buttons: Apply, Reject. Nothing else posts.

## What posting does
- **Route A** (`invoiceFromShipments` then `postDocument` as an Invoice): Dr Accounts Receivable (gross, customer as the name), Cr income account of each item's posting group (net), Cr tax. No cost of sales and no stock movement (flag `costedAtShipment`: both were booked at the shipment) (lib/inventory/shipping.ts, lib/accounting/documents.ts).
  - Links: one `shipment_invoice` link per shipment and one per shipment line carrying qty and amount. Counters: `shipment_lines.invoiced_qty`, SO line `billed_qty`, `sales_shipments.invoiced_amount`. The SO's `status` does NOT change (stays `Open`) (chapter 31).
  - Quantities on the invoice lines are base units and the rate is per base unit, so a "10 cartons" order prints as 240 pieces (chapter 31). Say so in the draft.
- **Route B/C:** Dr A/R, Cr income per item line, Cr tax; tracked items also Dr cost of goods sold / Cr inventory at FIFO lot cost and issue lots (chapter 11).
- **Both:** a row appears in `invoices` (Unpaid, stage `New`, `po_number` = the reference, due date resolved) linked by `journal_entry_id`, so it shows on the Collections Board under the customer (project if set), ages from its due date, and a promise or dispute can be recorded against it (lib/accounting/documents.ts `bridgeNativeInvoice`, chapter 20). Audit event `document_created`. If the Receivables mirror fails the entry stays posted and the error says so; do not post again, check the reconcile (lib/accounting/documents.ts line 987).
- Deleting the invoice later un-invoices exactly what it advanced (route A) (chapter 31).

## Refusals and what to tell the user
| System message | Say |
|---|---|
| "Choose the customer from the list - an invoice must be linked to a customer record so it can be collected." | A typed name is not enough; pick the customer (create it in the customer drawer if new). |
| "These shipments are already fully invoiced." | Everything shipped on these shipments is already billed; show the invoices that did it. |
| "All selected shipments must be for the same customer." / "...same currency - invoice them separately." | One invoice per customer and currency; I will draft separate ones. |
| "An item on these shipments has no income account set - set one on the item first." | An admin must fix the item (Products & Services); I cannot. |
| "Admins only" (403) | Route A is admin only; ask an admin to apply. |
| "The books are closed through YYYY-MM-DD..." | The date is locked. Choose a later date or ask an admin to reopen. |
| "X is set as not for sale. Turn on 'Can be sold' ..." | Item flag; an admin changes the item. |
| "This customer's currency is EUR - transactions for them must be entered in EUR." | The customer is locked to a currency. |
| "Enable multi-currency in Settings ..." / "Enter a valid exchange rate." | Needs settings or a rate from the user. Never invent one. |
| "Every line needs a product or service ..." | Sales lines need an item; I will ask which. |
| "Invoice N was posted to the ledger, but could not be recorded in Receivables (...)". | The entry exists; do not retry; an admin runs the reconcile check `ar_posted_unbridged`. |
| Proposal expired (410) | The card is older than 30 minutes; I will redraft. |

## Not possible today
- No file input, no OCR or vision, no matching tool, no document-creating proposal, no structured question card (chapter 72).
- SO line reads omit item, rate, qty, units and `billedQty`; SO list totals are wrong for SOs; no customer id on the SO list (chapter 31, lib/accounting/trade-documents.ts).
- Route A cannot invoice part of a shipment, cannot override price or tax, and drops the SO's project (lib/inventory/shipping.ts).
- A plain invoice cannot be linked to an SO or shipment, and a service line on an SO can never be marked invoiced (known-issues #13).
- No duplicate-number check (known-issues #5 is for bills; invoices behave the same: lib/accounting/numbering.ts), no customer On Hold or credit-limit check at posting.
- Posting a shipment, closing an SO line and editing an SO are not proposable (and an SO cannot be edited at all) (chapter 31).
- Posting an invoice from a proposal would run exactly the checks above and no more (app/api/documents/[type]/route.ts passes only `requireReason`, which matters for credits): the agent's own checks are the only protection against the gaps listed.
