---
id: bill-against-po-and-receipt
title: Record a supplier bill against a purchase order and goods receipt (three-way match)
triggers: ["bill for PO-0012", "match this bill to the purchase order", "supplier invoiced for what we received", "bill the goods receipt", "three way match", "invoice for GRN"]
chapters: [11-documents-and-posting, 30-purchasing-and-payables, 32-parties-and-master-data, 40-inventory-and-costing, 42-posting-groups-and-account-roles, 72-ai-console-and-mcp]
---
# Record a supplier bill against a purchase order and goods receipt

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** The agent finds the match and drafts; the person approves the card. (chapter 72 "How a proposal becomes an action")

## Goal
Make the supplier's invoice clear the goods-received-not-invoiced accrual, linked line by line to the receipt lines (and through them to the PO lines), with any price or quantity difference stated.

## What the user gives us
- The invoice (file or typed). Required: supplier, invoice number, invoice date, each line with quantity, unit and unit price. Wanted: PO number, delivery note number, due date, tax, currency, total.
- Read the fields as in `bill-from-uploaded-document` (needs new tool: `read_uploaded_document`).

## Steps
1. Supplier and duplicate check exactly as `bill-from-uploaded-document` steps 2-3 (needs new tool: `find_supplier_bill_duplicates`; known-issues #5).
2. Find the order: if the invoice names a PO, today `GET /api/inventory/po-open?supplierId=` (open, non-rejected POs with per-line `orderedBaseQty`, `receivedQty`, `remainingQty`, `unitsPerOrderUnit`, `rate`, `docNumber`); a fully received PO no longer appears there, so also use `GET /api/trade-documents/purchase-orders`. If it names a delivery note, search `GET /api/inventory/receiving` (last 200 receipts, includes `deliveryNoteNo`, `supplierId`, `grirTotal`, `billedAmount`, `open`). (app/api/inventory/po-open/route.ts, app/api/inventory/receiving/route.ts)
3. Find what is waiting to be billed: today `GET /api/accounting/bill-suggestions?supplierId=` (posted receipts with an un-billed balance and open POs; PO lines of stocked items are never offered) and, per receipt, `GET /api/inventory/receiving/bill?ids=<receiptId,...>` which returns each unbilled line: `qtyBase`, `billedQty`, `open`, `unitCost` (receipt currency, per base unit), `poQty`, `poLineId`. (app/api/accounting/bill-suggestions/route.ts, app/api/inventory/receiving/bill/route.ts)
4. Convert the invoice to base units: base qty = invoiced qty x the PO line's `unitsPerOrderUnit`; base price = invoiced unit price / `unitsPerOrderUnit`. Only convert across a unit pair the PO line, the item's pack setup or the X12-style unit table defines. (chapter 30 "Vocabulary", lib/inventory/uom.ts)
5. Match invoice lines to receipt lines (rules below). today: no tool does this for a typed or uploaded invoice; the EDI path does it for an 810 only. needs new tool: `match_bill_to_receipts`. (lib/edi/inbound.ts `matchGroup`)
6. Classify each line: exact (qty and price equal), price difference, quantity difference, no receipt. Compute the bill total and compare to the invoice total.
7. Non-stocked lines on the same PO (services, other charges): not on receipts. Draft them as ordinary Bill lines staged from the PO (`poLineId`, see `bill-suggestions` PO `lines`), in a SEPARATE bill, because a receipt-based bill cannot carry other lines. (lib/inventory/receiving.ts `billFromReceipts` builds only GRNI lines; chapter 30 section 6)
8. Dry run and draft: needs new tool: `propose_receipt_bill`. Body that will be applied: `POST /api/inventory/receiving/bill` `{ receiptIds, billDate, dueDate?, reference, taxRateId?, memo?, receivedDate?, prices?:[{lineId, unitCost}], controlClassId?, controlLocationId? }`. Admins only. Not proposable by the console today. (app/api/inventory/receiving/bill/route.ts, lib/pax/policy.ts)
9. After the click: attach the original (needs new tool: `attach_source_document`), report the `docNumber` and link.

## Matching rules
- A receipt line is the unit of matching: supplier equal, receipt `Posted`, same currency as the invoice, un-billed qty = `qtyBase - billedQty` above 1e-6. (lib/inventory/receiving.ts, lib/edi/inbound-server.ts line 375)
- PO line known: only that PO line's receipt lines. PO number absent: candidate receipt lines are the item's un-billed lines across that supplier's receipts, oldest first; more than one explanation -> ask.
- **Exact quantity**: invoiced base qty equals the sum of un-billed qty within 1e-6 (relative). Same tolerance the EDI path uses. Anything else is a quantity difference, never rounded to fit. (lib/edi/inbound.ts `near`)
- **Exact price**: invoice base price equals the receipt's `unitCost` within 1e-6. Anything else is a price difference. (`near` again; the EDI inbound-order check also treats a >1% move from list price as a flag: lib/edi/inbound.ts `PRICE_TOLERANCE`)
- Item: PO line item, or the supplier's part number for that pack level; never by "similar" description. (chapter 32)
- **Hard limit of `billFromReceipts`**: it bills the WHOLE un-billed remainder of EVERY line of each receipt chosen; it cannot take a subset of lines or a smaller quantity at creation. The EDI matcher therefore accepts only the oldest run of receipts whose un-billed quantities equal the invoice, with nothing else un-billed on them. (lib/inventory/receiving.ts lines 394-405, lib/edi/inbound.ts `matchGroup`)
- Partial billing today is two steps: create the bill for the whole remainder, then `PATCH /api/inventory/receiving/bill` `{ billEntryId, lines:[{linkId, qty, unitCost?}] }` to lower a line's qty (more than zero, at most receipt qty minus billed by others). A line cannot be dropped or added. This is clumsy and leaves a window where the bill is too big; the right fix is `bill_from_receipt_lines` (see Not possible today). (lib/inventory/receiving.ts `editBillFromReceipts`)

## Ask the user when
- More than one PO or set of receipts could explain the invoice: "Which of these does the invoice cover?" Options: each PO/receipt set with number, date, un-billed qty and amount.
- Invoice quantity is lower than un-billed: "The invoice bills <x> of <y> received on <GRN>. Bill only <x>?" Options: "Bill <x> (will need a correction step)", "Bill everything received", "Ask the supplier (open a supplier query)".
- Invoice quantity is higher than received/un-billed: it cannot be billed from the receipt. "<n> more than we have received. Has the rest been delivered?" Options: "Record the missing receipt first", "Bill only what was received", "Raise a supplier query: Goods Not Received".
- Price differs: "Invoice <p1>, receipt <p2> per <unit> (difference <amount>). What is it?" Options: "Supplier price rose, bill at invoice price (difference to purchase price variance, share on stock still held goes into lot cost)", "Wrong invoice, raise a supplier query: Incorrect Amount", "Hold".
- Unit differs (kg vs bag): confirm the conversion; do not assume.
- Currency of the invoice differs from the receipt's: refuse and ask; a receipt bill is posted in the receipt's currency at its rate.
- Duplicate reference found; date in a closed period; tax rate (one `taxRateId` applies to every line of a receipt bill).
- A stocked item and no receipt exists: "Record the receipt first?" Options: "Yes, I will receive it", "Post a direct bill (bypasses the match, creates stock now)". Never bill a stocked PO line from the PO. (chapter 30 "Never do")

## Checks before drafting
1. Duplicate reference. 2. Receipts Posted, same supplier, same currency and (if foreign) same exchange rate across all chosen receipts, else "bill them separately". 3. Nothing already fully billed ("already fully billed" error). 4. Period lock covers the bill date. 5. Admin role: a non-admin cannot run `billFromReceipts`, say so and name an admin. 6. A price difference needs a Purchase Price Variance account on the item's posting group (else refused). 7. Over-billing: bill qty never above the un-billed remainder. 8. Invoice total vs computed goods + tax. 9. Tax: only a flat `taxRateId` is supported on this path. (lib/inventory/receiving.ts; chapter 42)

## The draft the person reviews
Beside the invoice image: matching table (item, PO qty, received, billed before, this bill qty, receipt price, invoice price, amount), supplier, reference, bill/due/received dates, tax rate, total, and the journal (Dr GR/IR per item group, Dr Purchase Price Variance if any, Dr input tax, Cr A/P). Highlight: every non-exact line, whole-receipt billing larger than the invoice, derived due date, and the invoice-vs-bill total difference.

## What posting does
Posts a native Bill: Dr the GRNI account of each item's group at the receipt's recorded cost, Cr A/P; price differences Dr/Cr Purchase Price Variance, with the share on stock still in the lot moved into lot cost. Creates one `receipt_bill` link per receipt line (qty, amount); raises receipt line `billedQty`, PO line `billedQty` and receipt `billedAmount`; creates the `ap_bills` row. Due date from the supplier's terms when none is given. (lib/inventory/receiving.ts, chapter 30 section 6)

## Refusals and what to tell the user
- "All selected receipts must be for the same supplier." / "...different currencies - bill them separately." / "...different exchange rates..." -> split into one bill each.
- "These receipts are already fully billed." -> find the existing bill via the receipt's links (`GET /api/transactions/links?id=<receiptId>&type=GoodsReceipt`).
- "<item>: its posting group has no Purchase price variance account..." -> admin maps it in Posting Groups.
- "Admins only" (403). Closed books message. Edit refusal: "This document has payments or credits applied..." -> remove payments first.
- Voiding or editing a receipt that has a bill: "delete the bill first". (lib/inventory/void.ts)

## Not possible today
- A bill for part of a receipt, or for chosen lines only (`bill_from_receipt_lines` needed).
- Supplier-reference duplicate lookup (known-issues #5); no over-receipt cap and no PO-versus-receipt price check at receiving (#9).
- Tax codes (`taxCodeId`) and per-line tax on a receipt bill; receipt bill plus service lines in one bill.
- Console cannot propose `/api/inventory/receiving/bill` or `/api/documents/*`. Payment runs post nothing (#16).
- Doc mismatch: the `prices` field comment in the type says "home currency"; the code compares it in the bill's (receipt's) currency. Code wins. (lib/inventory/receiving.ts `receiptLineBillCalc`)
