---
id: bill-against-po-and-receipt
title: Record a supplier bill against a purchase order and goods receipt (three-way match)
triggers: ["bill for PO-0012", "match this bill to the purchase order", "supplier invoiced for what we received", "bill the goods receipt", "three way match", "invoice for GRN"]
chapters: [11-documents-and-posting, 30-purchasing-and-payables, 32-parties-and-master-data, 40-inventory-and-costing, 42-posting-groups-and-account-roles, 72-ai-console-and-mcp]
---
# Record a supplier bill against a purchase order and goods receipt

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Billing from receipts is **admins only** and needs the Supply Chain (manufacturing) module, so for anyone else the card will be refused at Apply: say so up front and suggest an admin applies it (app/api/inventory/receiving/bill/route.ts).

**Talk in business words.** Supplier name, their invoice number, PO-, GRN- and BILL- numbers, item names, quantities with units, amounts with currency. Never ids, routes, field names or JSON Write dates as 15 Dec 2026 and amounts as 12,500.00 USD (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Normal shape: supplier and duplicate check, receipts, receipt lines, (ask once), propose.

## Where the books are
Receipts and receipt bills exist only when the books are kept in the app. If the books are in QuickBooks, Xero or Sage, the bill is entered there (lib/pax/prompt.ts); see `bill-from-uploaded-document` for the QuickBooks path.

## Steps
1. **Supplier and duplicate check, one step:**
   - `api_get` `/api/payables/suppliers` with query `search=<name>` and `fields:["id","name","currency","status"]` (app/api/payables/suppliers/route.ts).
   - `api_get` `/api/search` with query `q=<their invoice number>`: an existing ledger entry with that reference shows under "Transactions" (lib/search.ts). Posting does not refuse a repeated reference (known-issues #5).
2. **What is waiting to be billed:** `api_get` `/api/accounting/bill-suggestions` with query `supplierId=<id>` returns `goodsReceipts` (posted receipts with an unbilled balance: receipt number, date, currency, balance) and `purchaseOrders` (open POs; PO lines of stocked items are never offered) (app/api/accounting/bill-suggestions/route.ts).
3. **Receipt lines:** `api_get` `/api/inventory/receiving/bill` with query `ids=<receiptId,receiptId>` returns each unbilled line: `id`, `receiptNo`, `itemName`, `baseUom`, `qtyBase`, `billedQty`, `open`, `unitCost` (receipt currency, per base unit), `poQty`, `currency` (app/api/inventory/receiving/bill/route.ts).
4. **Compare** the invoice to the receipt lines (rules below) and **ask once** about every difference.
5. **Propose:** `api_write` POST `/api/inventory/receiving/bill` with body
   `{ receiptIds, billDate, dueDate?, reference:<their invoice no.>, taxRateId?, memo?, receivedDate?, prices?:[{ lineId:<receipt line id>, unitCost }] }`
   (lib/inventory/receiving.ts `BillFromReceiptsInput`). Send `prices` only for lines whose invoice price differs from the receipt's. Summary example: "Bill GRN-0042 for Northwind Ltd as their invoice NW-4471 dated 10 Dec 2026, 1,230.00 GBP, clearing goods received not invoiced."
6. **Services or other charges on the same PO** are not on receipts. They go on a SEPARATE ordinary bill (`POST /api/documents/Bill`, lines with `poLineId`, see `bill-from-uploaded-document`), because a receipt bill carries only receipt lines (lib/inventory/receiving.ts `billFromReceipts`).

## Matching rules
- A receipt line matches when supplier, currency and item agree and it still has an unbilled quantity (`open` above 1e-6) (lib/inventory/receiving.ts).
- Convert the invoice to base units with the PO line's units per order unit; never across units the item does not define (lib/inventory/uom.ts).
- Quantity and price are "exact" only within 1e-6; any other difference is a question, never rounded to fit (lib/edi/inbound.ts `near`).
- **A receipt bill bills the WHOLE unbilled remainder of every line of each receipt chosen.** It cannot take some lines or a smaller quantity (known-issues #25, lib/inventory/receiving.ts `billFromReceipts`). If the invoice covers less, ask (below); the correction afterwards is `PATCH /api/inventory/receiving/bill` `{ billEntryId, lines:[{ linkId, qty, unitCost? }] }` (lib/inventory/receiving.ts `editBillFromReceipts`).
- One tax rate applies to every line of a receipt bill; tax codes are not supported on this path.

## Ask the user (once, all together)
- More than one receipt or PO could explain the invoice: list them by number, date and unbilled amount.
- The invoice bills less than was received: "The invoice bills 40 of 50 kg received on GRN-0042. Bill all 50 now and correct it afterwards, or wait?"
- The invoice bills more than was received: it cannot be billed from the receipt. "Has the rest been delivered? Record the receipt first, or bill only what was received?"
- A price difference: "Invoice 2.10, receipt 2.00 per kg. Bill at the invoice price (the difference goes to purchase price variance, and the share on stock still held goes into its cost)?"
- Tax rate, due date (else the supplier's terms), and a currency that differs from the receipt's (refused: bill in the receipt's currency).
- A stocked item with no receipt: never bill it from the PO; ask whether to record the receipt first.

## Never do
- Never bill a stocked PO line straight from the PO: that double-counts stock (chapter 30).
- Never mix receipts of different suppliers, currencies or exchange rates in one bill.
- Never round a quantity or price to make the match work.
- Never say the bill exists before Apply.

## What Apply does
Posts a native Bill: Dr the goods-received-not-invoiced account of each item's group at the receipt's cost, Dr/Cr purchase price variance for any price difference (the share on stock still held moves into the lot's cost), Dr input tax, Cr Accounts Payable. Links each receipt line to the bill and raises the billed quantities on the receipt and PO lines; creates the Payables row (lib/inventory/receiving.ts, chapter 30).

## Refusals and what to tell the user
- "Admins only" (403) -> an admin must apply it.
- "All selected receipts must be for the same supplier." / "...different currencies - bill them separately." / "...different exchange rates..." -> one bill per supplier and currency.
- "These receipts are already fully billed." -> find the existing bill on the receipt.
- "<item>: its posting group has no Purchase price variance account..." -> an admin maps it in Posting Groups (chapter 42).
- "The books are closed through ..." -> later date, or an admin reopens.

## Known gaps
- No tool reads the uploaded invoice; the user types or pastes it (lib/pax/tools.ts).
- No bill for part of a receipt or chosen lines only, in one step (known-issues #25).
- No over-receipt cap and no PO price check at receiving (known-issues #9).
- Documentation mismatch: the `prices` comment says "home currency", but the route shows and compares prices in the receipt's currency. The code wins (lib/inventory/receiving.ts, app/api/inventory/receiving/bill/route.ts).
