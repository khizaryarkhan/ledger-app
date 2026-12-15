---
id: purchasing-and-payables
title: Purchasing and Payables (PO, receipt, bill, supplier payments)
modules: [manufacturing, payables, accounting]
code: [lib/accounting/trade-documents.ts, lib/accounting/po-workflow.ts, lib/accounting/po-workflow-server.ts, lib/accounting/po-supplier-server.ts, lib/inventory/receiving.ts, lib/inventory/void.ts, lib/inventory/expected-delivery.ts, lib/inventory/sourcing.ts, lib/inventory/order-options.ts, lib/payables/transactions.ts, lib/po-push.ts, app/api/trade-documents, app/api/inventory/receiving, app/api/inventory/po-open, app/api/accounting/bill-suggestions, app/api/payables, app/api/supplier-portal]
---
# Purchasing and Payables

## What this is
Buying goods in this system is a chain of separate documents: a Purchase Order (PO) records the commitment and posts nothing; a Goods Receipt (GRN) records what physically arrived and does post (stock in, an accrual out); a Bill records what the supplier invoiced and clears the accrual into Accounts Payable. "Matching a supplier bill to a PO or receipt" means making the Bill reference the receipt lines (or PO lines) it covers, so billed quantity and amount are tracked against what was ordered and received.

There are TWO separate purchase-order systems. Only the first is the one that matters for receiving and billing.
1. The trade-document PO (`trade_documents` with `kind = 'PurchaseOrder'`): native, feeds Receiving and Bills. Everything below is about this one unless stated.
2. Payables' own PO (`purchase_orders`, screen `/payables/purchase-orders`): an approval-and-push workflow whose only outlet is creating a PO in QuickBooks/Xero (`lib/po-push.ts`). It never posts, never receives stock and never becomes a local bill.

## Vocabulary
- **Order unit vs base unit.** A PO line is written in an ORDER unit (a case, a 25 kg bag, a kg). The item's BASE unit is what stock, lots, receipts and costing use. `unitsPerOrderUnit` converts: base quantity = order quantity x `unitsPerOrderUnit`. `qty` and `rate` on a PO line are per ORDER unit; `orderedBaseQty`, `receivedQty` and `billedQty` on `trade_document_lines` are in BASE units.
- **GRN / goods receipt**: `goods_receipts` + `goods_receipt_lines`. Numbered `GRN-`.
- **GR/IR or GRNI**: the clearing (accrual) account "goods received, not invoiced". A receipt credits it; a bill from receipts debits it.
- **Bill**: a native Bill is a `journal_entries` row with `source_type = 'Bill'`, mirrored into `ap_bills` (so it appears in Payables). Numbered `BILL-`. The supplier's own invoice number goes in `reference` (shown as "Supplier ref / Bill no.").
- **Stocked (tracked) item**: an item kind with inventory (raw material, finished, stock item, WIP). Service, non-inventory and other-charge items are untracked.
- **Closed line**: a PO line the buyer has stopped expecting (reason code kept). Ordered/received history is not rewritten.
- **Promise vs request**: `requested_date` (what we asked), `promised_date` (what the supplier committed to), `original_promised_date` (the first promise, never overwritten).

## How it works

### 1. Purchase order (trade document)
1. Created through `createTradeDoc` (`POST /api/trade-documents/purchase-orders`). Status starts `Open`. Admin roles only (`company_admin`, `super_admin`).
2. The form picks a supplier, then lines. Each stocked-item line is priced and measured in an order unit offered by `orderOptions` (the item's own unit, the supplier's unit, inner pack, outer pack), taken ONLY from that supplier's link (`item_supplier_skus`). `unitsPerOrderUnit` is stored on the line.
3. Line facts stored: `qty`, `rate`, `amount` (net, 2dp), `taxRateId`/`taxAmount`, `orderUom`, `packLevel`, `unitsPerOrderUnit`, `orderedBaseQty` (6dp), `supplierSkuId`, `skuId`, `requestedDate`.
4. Header facts stored: supplier (`partyId`, `partyLabel`), `issueDate`, `expiryDate` (labelled "Delivery date" on a PO), currency/rate, `shipToLocationId` (null = default location), `salesOrderId` (the sales order this purchase serves), and terms (payment days, discount, Incoterm) COPIED from the supplier at creation so later supplier edits never rewrite the order.
5. Posting: none. A PO has no ledger impact.

### 2. Stage (the single status column on a PO)
`derivePoStage` shows the richest true state, in this priority: Rejected, Revision proposed, a manual stage the user picked, then fulfilment facts (Late, Partly received, Received/Cancelled), then Confirmed, Sent, Created.
- Created: nothing yet. Sent: emailed (`sent_at`). Confirmed: `confirmed_at` set (supplier confirmed in the portal, or a person recorded it).
- Fulfilment is derived from receipts and never typed: a line is Received when `receivedQty >= orderedBaseQty` (within 1e-6), Late when not complete and its due date (`promised_date` else `requested_date`) is before today, Partly received when something arrived.
- A PO where every line is Received or closed reads Received only if something was actually received; if every line was closed with nothing received it reads Cancelled.
- Manual stages: On hold, Cancelled and org-defined stages (`po_stages`). Created, Sent, Revision proposed, Confirmed and Rejected cannot be picked by hand; each has its own action.
- `trade_documents.status` (Open / Partial / Closed) is NOT this stage. It only moves when the PO is billed (see section 6). Receiving does not change it.

### 3. Send to supplier and the supplier portal
- `POST /api/trade-documents/purchase-orders/send` emails from the user's own connected mailbox: one PDF per PO and one private portal button per PO. Up to 10 POs per email, all for ONE supplier. A rejected PO cannot be sent. Sending stamps `sent_at` (first send only).
- One live `supplier_portal_tokens` row per PO; a resend keeps the link and extends it (30 days).
- The public page `/supplier-portal/[token]` shows only that PO. The supplier can Confirm, Decline or Propose changes (quantity and date per line, never price).
- Confirm sets `confirmed_at`. Decline sets `rejected_at` immediately (refused if anything was received or invoiced on the PO).
- A proposed revision is only STORED (`po_supplier_responses` status `pending`, with `po_line_revisions`). The PO shows "Revision proposed" until a user decides in the workflow route (`action: "decide"`), line by line. A new proposal supersedes an unanswered older one. A proposal that changes nothing is treated as a confirmation.
- Accepting a line re-prices it at the SAME rate for the new quantity (`repriceLine`), recomputes header totals, moves the PO to Confirmed and counts a moved date as a promise revision.
- The buyer (the PO's creator) is emailed when the supplier answers. An inbound EDI 855 goes through the same `recordSupplierResponse` path.

### 4. Confirm / promise dates without the portal
`PATCH /api/trade-documents/[kind]/[id]/confirm` records the counterparty's reference (`party_ref`: on a PO this is the supplier's confirmation number), a promised date per line or for all, "sent" and "confirmed". A moved promise is counted; the first promise is kept. Nothing here touches quantity or money. Estimates cannot be confirmed.

### 5. Goods receipt
- `POST /api/inventory/receiving` (`postGoodsReceipt`). Requires the `manufacturing` module and `canPostInventoryTxn`. One receipt can carry many lines from many POs of the same visit, and receipts with no PO ("receive without a PO") are allowed.
- Each line: item, base quantity (`qtyBase`), cost per base unit (`unitCost`, in the receipt currency), optional lot number, supplier batch (GS1 AI 10), production, best-before and expiry dates, optional line location. From a PO line, the screen sends `poId`/`poLineId` and cost = rate / `unitsPerOrderUnit`.
- Posting: Dr the item group's inventory account, Cr the group's GRNI account, at home-currency cost (cost x exchange rate). A FIFO cost lot is created per line (even at zero cost; a zero-cost line posts no GL amount).
- After posting: `goods_receipt_lines` rows, `trade_document_lines.receivedQty` is increased by the base quantity, and a `po_receipt` link is created from the PO to the receipt.
- Lot numbers are unique across the org. A lot number repeated within one receipt is replaced by a fresh system number; a number that already exists in stock is refused by name, before anything posts. Finished-product and WIP lots always get system numbers.
- If any lot cannot be created after the entry posts, the whole receipt is voided automatically and an error says so.
- A receipt above the org's approval threshold (`requiresApproval("goods_receipt")`) is NOT posted; it is staged for approval and the response is `{ pending: true }`.
- `delivery_note_no` holds the supplier's delivery note / ASN number. Expected deliveries (what a supplier says is coming) can pre-fill a receipt; they never create stock.
- Open PO lines offered for receiving come from `GET /api/inventory/po-open`: only POs that are not Closed/Cancelled/Converted and not rejected; a line is offered while `orderedBaseQty - receivedQty` is above epsilon and the line is not closed.

### 6. Bill: four ways it is created (and what each links)
A. **Bill from receipts** (`billFromReceipts`, `POST /api/inventory/receiving/bill`, admins only). This is the three-way match for stocked goods.
   1. All selected receipts must be the same supplier, the same currency and (if foreign) the same exchange rate, otherwise "bill them separately".
   2. Each receipt line is billed for its un-billed remainder: `qtyBase - billedQty`, at the receipt's recorded unit cost (`amount = round2(round4(qty x unitCost))`). Fully billed lines are skipped; if nothing is left it errors "already fully billed".
   3. Posted as a Bill whose lines Dr the GRNI account of each item's group, Cr A/P. The Bill is in the receipts' currency at their rate, so GRNI clears exactly; any FX difference belongs to the later payment.
   4. Due date: if none is given, the supplier's payment terms are used.
   5. One `receipt_bill` link per billed receipt line records `fromLineId` (receipt line), `toLineId` (the journal line), `qty` and `amount`. The receipt line's `billedQty`, the linked PO line's `billedQty`, and the receipt's `billedAmount` are increased.
B. **Price differs from the receipt (P-03).** The caller may send the supplier's invoice unit price per receipt line (`prices`, per base unit in bill currency). GRNI still clears at the receipt's value; the difference is a separate line to the group's Purchase Price Variance account (refused with a message if the group has none mapped). The share of the difference on stock still held in the lot (remaining / original quantity) is moved into the lot's cost; the share on stock already used stays in variance.
C. **Bill lines staged from a PO** (non-stocked items only): on the New Bill form, "Add from purchase order" copies a PO's billable lines into the Bill's own editable items table, tagged with `poId`/`poLineId`. Nothing posts until Save. On posting, the PO line's `invoicedAmount` is advanced, the PO status is recomputed (Open / Partial / Closed) and a `po_bill` link is created. A line already partly billed is offered as a single lump line (qty 1) for the remaining amount.
D. **Convert a PO** (`POST /api/trade-documents/purchase-orders/[id]/convert`, admins only): progress-bills a PO in full, by percent, or by explicit line amounts, repeatable until nothing remains.
- **A PO line for a STOCKED item can never be billed from the PO** (C and D both refuse or never offer it). Stocked goods must be received first, then billed from the receipt. This rule exists because billing from the PO once double-counted stock and left GRNI uncleared.
- A direct Bill with stocked items and no PO or receipt is still allowed by the system: it posts Dr Inventory / Cr A/P and creates lots. That bypasses the match; flag it when you see it.

### 7. The matching table and editing a matched bill
- Opening a Bill that came from receipts shows a matching table (PO qty, received, billed so far across all bills, this bill's qty, rate, amount), built from the `receipt_bill` links (`GET /api/inventory/receiving/bill?billEntryId=`). A "view journal entry" toggle shows the ledger rows.
- `PATCH /api/inventory/receiving/bill` (`editBillFromReceipts`, admins only) corrects quantity and/or invoice price of lines ALREADY on the bill, in place (same Bill id and number). Lines cannot be added or removed that way (delete and recreate instead). New quantity must be above zero and no more than receipt qty minus billed by others. Refused if payments or credits are applied (`hasSettlementLink`), if the Bill is reversed, or if the book-close date covers either the old or new date.
- Deleting a Bill (`deleteDocument`, owned by the ledger chapter) first reverts what it advanced: receipt line `billedQty`, PO line `billedQty`, receipt `billedAmount` (from each `receipt_bill` link) and PO line `invoicedAmount` plus PO status (from the Bill's stored lines). So after deleting the only bill, the receipt is un-billed and can be voided.

### 8. Correcting or voiding a receipt
- Void (`voidGoodsReceipt`, `DELETE /api/inventory/receiving/[id]`): refused if the receipt has been billed (`billedAmount` above half a cent or any `receipt_bill` link) and refused if the received stock has since been consumed or sold. On success lots and movements are unwound, PO `receivedQty` is reduced, the journal entry is deleted (refused if its date is inside the closed books).
- Edit (`editGoodsReceipt`, `PATCH /api/inventory/receiving/[id]`): validates the corrected receipt, voids the original, then posts a NEW receipt with a new `GRN-` number. Supplier cannot be changed this way. Same guards as void.

### 9. Closing and rejecting
- Close a PO line (`POST /api/inventory/po-lines/[id]/close`, `DELETE` to reopen): needs a reason code (`supplier_cannot_deliver`, `ordered_in_error`, `replaced`, `customer_cancelled`, `price_dispute`, `other`). Only PO lines. A closed line is never offered for receiving again.
- Reject a PO (`workflow` action `reject`, reason required, reopenable): refused once anything has been received. A rejected PO is not sent, not offered to Receiving, and cannot be answered further by the supplier.
- Delete a PO (`DELETE /api/trade-documents/[kind]/[id]`, admins): refused if it has been converted, is Partial/Closed, or any line has received, billed or invoiced quantity.

### 10. Supplier payments, runs, queries (Payables module)
- Paying a native bill is a `BillPayment` ledger document (posting rules are in the ledger chapter). A payment settles bills via `transaction_links` relation `payment`; `ap_bills` amounts are a cache.
- **Payment runs** (`payment_runs`, `/payables/payment-runs`): a tracking workflow with statuses Draft, Pending Approval, Approved, Scheduled, Posted, Cancelled. Create (admin), approve, schedule (only from Approved). The code reviewed has no writer that posts money for a run or sets Posted; do not tell a user a run has paid anything.
- **Synced bills approval** (QuickBooks/Xero bills mirrored in `ap_bills`): `approval_status` moves through Synced / Pending Review / Pending Approval / Approved / Rejected / On Hold / Ready for Payment / Scheduled / Paid via the `/api/payables/bills/[id]/*` routes (send-for-approval emails an approver; approve can push an approval certificate to QBO/Xero).
- **Supplier queries** (`ap_supplier_queries`, `/payables/supplier-queries`): the payables equivalent of a dispute. Categories include Missing PO, Incorrect Amount, Duplicate Bill, Wrong Tax, Goods Not Received, Supplier Statement Mismatch. Statuses Open, Under Review, Resolved, Rejected, Closed. Can reference a supplier, a bill and a PO.
- **Supplier transaction feed** (`lib/payables/transactions.ts`): one list of Bills, Expenses, Vendor Credits, Bill Payments, POs (both PO tables) and Goods Receipts per supplier. Native Bills open at `/accounting/transactions/[entryId]`; synced bills at `/payables/bills/[id]`.

## Rules the system enforces
- A PO needs a valid issue date, at least one line with an item or account and a non-zero amount, and a supplier (or label). (lib/accounting/trade-documents.ts)
- Every order unit must be a known unit or pack type, or the line is refused. (lib/accounting/trade-documents.ts, lib/inventory/uom.ts)
- Sourcing: a PO, a Bill and an Expense line naming an item are refused if the item is not purchasable or, for a "restricted" item, not linked to that supplier. An "open" item may be bought from anyone, in its base unit. Vendor credits, job work and goods receipts are exempt. (lib/inventory/sourcing.ts, lib/inventory/sourcing-server.ts)
- The ship-to location on a PO must be an active location of the same org. (lib/accounting/trade-documents.ts)
- Quantities are stored to 6 decimals; amounts to 2. (lib/accounting/trade-documents.ts, lib/inventory/round.ts)
- A receipt needs a valid date and at least one line with an item and a non-zero quantity; only tracked (stocked) items can be received; a foreign-currency receipt needs multi-currency enabled and a positive rate. (lib/inventory/receiving.ts)
- A receipt line's PO progress is advanced by the base quantity received; there is no server check that stops receiving more than ordered or at a price different from the PO. Over-receipt is a screen warning, not a refusal. (lib/inventory/receiving.ts)
- A bill from receipts cannot mix suppliers, currencies or (foreign) rates, and cannot bill more than the un-billed remainder of a receipt line. (lib/inventory/receiving.ts)
- A bill price difference needs a Purchase Price Variance account mapped on the item's posting group. (lib/inventory/receiving.ts)
- A receipt with a bill against it cannot be voided or edited; delete the bill first. (lib/inventory/void.ts)
- A PO converts only while not fully invoiced; progress billing can never exceed a line's remaining amount. (lib/accounting/trade-documents.ts)
- A supplier's confirm/decline from the portal applies at once; a revision never changes the order until a user accepts. Accepting is refused if the line already received more than the proposed quantity or was billed beyond the proposed amount. (lib/accounting/po-supplier-server.ts)
- Supplier portal and POs: decline is refused once goods were received or invoiced. (lib/accounting/po-supplier-server.ts)
- Creating or converting a PO, and billing from receipts, are admin-only actions; receiving needs the inventory-posting permission. (app/api/trade-documents, app/api/inventory/receiving)
- Posted bill editing is refused when payments or credits are applied. (lib/inventory/receiving.ts)

## What it reads and writes
- `trade_documents`, `trade_document_lines` (PO and its progress: `received_qty`, `billed_qty`, `invoiced_amount`, `closed`, dates).
- `goods_receipts`, `goods_receipt_lines` (`billed_qty`, `billed_amount`), `inventory_lots`, `inventory_movements`.
- `journal_entries` / `journal_lines` (receipt entry, bill entry), `ap_bills` (mirror of a posted bill), `transaction_links` (relations `po_receipt`, `receipt_bill`, `po_bill`, `payment`).
- `po_stages`, `po_supplier_responses`, `po_line_revisions`, `supplier_portal_tokens`.
- `expected_deliveries` (+ lines, packages), `item_supplier_skus`, `item_part_numbers`.
- Payables: `payment_runs`, `ap_supplier_queries`, `purchase_orders`, `purchase_order_lines`, `purchase_requests`, `ap_approvals`.
Column lists: docs/bible/generated/schema.md (`### trade_documents`, `### goods_receipts`, `### ap_bills`, `### payment_runs`, `### ap_supplier_queries`).

## Screens and routes
- Screens: `/accounting/trade/[kind]` (Purchase Orders, Estimates), `/supply-chain/receiving`, `/accounting/new/Bill`, `/accounting/transactions/[id]`, `/payables/bills`, `/payables/purchase-orders`, `/payables/payment-runs`, `/payables/supplier-queries`, `/payables/suppliers`, public `/supplier-portal/[token]`.
- Routes: `/api/trade-documents/[kind]` (list/create; kinds `estimates`, `purchase-orders`, `sales-orders`), `/api/trade-documents/[kind]/[id]/{confirm,convert,lines,workflow}`, `/api/trade-documents/[kind]/send`, `/api/inventory/po-open`, `/api/inventory/receiving`, `/api/inventory/receiving/[id]`, `/api/inventory/receiving/bill`, `/api/inventory/po-lines/[id]/close`, `/api/accounting/bill-suggestions?supplierId=`, `/api/supplier-portal/[token]`, `/api/payables/*`.

## How to match a supplier bill (agent procedure)
1. Identify the supplier (see chapter 32). Never guess between two similar names.
2. Look for a duplicate first: the same supplier with the same `reference` (compare case-insensitively; the EDI path does exactly this). The native posting path does NOT refuse a repeated supplier reference, so only your check protects against double entry. Also compare total and bill date. **Today there is no route that can look a bill up by its supplier reference**: `GET /api/payables/bills?search=` matches only `billNumber`, the internal `BILL-` number, and does not return `reference`. A duplicate check by reference needs a new tool (see the playbooks and known-issues #5) (`app/api/payables/bills/route.ts`).
3. Look for what the bill covers: posted receipts of that supplier with un-billed quantity (`GET /api/accounting/bill-suggestions?supplierId=`) and open POs with remaining billable amount. If the bill carries a PO number, find the PO by `doc_number`; if it carries the supplier's delivery note, search `goods_receipts.delivery_note_no`.
4. Stocked goods: bill from the receipt, quantity in BASE units. Convert the invoice's pack quantity with `unitsPerOrderUnit` before comparing to receipt quantity. **Creating a bill from receipts takes whole receipts: it bills the whole remaining quantity of every line of each receipt chosen.** A part-quantity invoice can only be corrected afterwards, by editing the bill's quantity or price per line (a line cannot be dropped that way) (`lib/inventory/receiving.ts` `billFromReceipts`, `editBillFromReceipts`).
5. If invoiced quantity or price differs from the receipt, state the difference; a price difference is handled with the invoice price field (variance), a quantity above received cannot be billed from the receipt.
6. Services and other untracked items: stage the PO lines or use plain item/account lines.
7. If no receipt exists for stocked goods, ask: the goods may not have been received yet, or a receipt is missing.

## Ask the user when...
- The supplier name on the document matches more than one supplier, or none.
- A bill's quantities do not equal the un-billed quantity of any set of receipts (partial delivery, different pack size, supplier shipped more or less).
- The invoice unit differs from the PO unit (kg vs bag): confirm the conversion; do not assume it.
- The bill price differs from the PO or receipt price (variance versus a wrong invoice versus a supplier query).
- The same supplier reference already exists: duplicate, a correction, or a different invoice that reuses the number.
- The currency on the document differs from the supplier's or PO's currency.
- The bill's date is in a closed period.
- A stocked item appears on a bill with no receipt: record the receipt first, or bill directly as an exception.
- Several POs or receipts could explain one bill.

## Never do / the system refuses
- Never bill a stocked item straight from a PO.
- Never void or edit a receipt that has a bill; delete the bill first.
- Never reject a PO after goods were received; close lines instead.
- Never post a duplicate supplier invoice without the user confirming it is not a duplicate.
- Never invent a PO number, receipt number or conversion factor.
- Never change a supplier's price on the PO through the portal route; the supplier can only change quantity and date.
- Do not use Payables' own `purchase_orders` as if it fed Receiving; it does not.
- Do not tell a user a payment run has paid anything.

## Known gaps, not built
- No PO edit path after creation (a confirmed PO cannot drop back to Sent; correct by delete and recreate if nothing progressed, or by supplier revision).
- No server-side cap on over-receiving, and no check of receipt price against PO price.
- No automatic duplicate-supplier-invoice refusal on native bills.
- A PO header `status` stays Open after full receipt; it only changes on billing.
- Bills are not matched by uploaded document: nothing in the code reads a PDF or photo; an agent must extract the fields itself and call the routes.
- Payment runs do not create payments.

## Discrepancies
- CLAUDE.md (2026-10-26 section) says deleting an Invoice made from shipments leaves the shipment stuck as invoiced. The code (`deleteDocument`) now reverts it from line-level links; that gap is closed (invoices made before line links existed have none and are left as they were).
- CLAUDE.md (2026-10-28 section) says there is no supplier email/portal and "sent" is not stamped on email. The code has both: the supplier portal exists and sending a PO stamps `sent_at`.
- CLAUDE.md says "Sent is stamped only by this email"; manual stamping also exists through the confirm route (`markSent`) and EDI marking.
- The sales-side header comment in `lib/inventory/shipping.ts` says invoice lines carry no itemId; the code now names the item and uses `costedAtShipment` (see chapter 31).
- Bill-from-PO: CLAUDE.md describes `po_bill` link amounts as tax-inclusive for conversion and net-only for staged lines; both are true in code (`convertTradeDoc` adds tax, staged lines are net-only).
