---
id: sales-orders-and-shipping
title: Estimates, Sales Orders, Shipping and Invoicing from Shipments
modules: [accounting, manufacturing, receivables]
code: [lib/accounting/trade-documents.ts, lib/inventory/shipping.ts, lib/inventory/void.ts, lib/inventory/order-options.ts, lib/customer-ship-to-server.ts, lib/party-terms.ts, app/api/trade-documents, app/api/inventory/shipping]
---
# Estimates, Sales Orders, Shipping and Invoicing from Shipments

## What this is
Selling goods is a chain that mirrors buying: an Estimate (quote) or Sales Order (SO) records intent and posts nothing; a Shipment records goods physically leaving and posts the cost of sales; an Invoice created from shipments posts the revenue and the receivable. An SO is never converted to an invoice directly; it is fulfilled by shipments and invoiced from them. An Estimate is the opposite: it is progress-invoiced straight into Invoices.

There is NO "standing sales order" concept, status or table in the code. Do not invent one. If a user says "standing order" (a repeating customer order), ask what they mean: an SO that is shipped in several partial shipments, or a recurring Invoice template (`recurring_templates`, ledger chapter).

## Vocabulary
- **Estimate**: `trade_documents.kind = 'Estimate'`. Item lines only. Non-posting.
- **Sales Order (SO)**: `kind = 'SalesOrder'`. Non-posting. Lines have pack-level units like a PO, from the item's finished-product SKUs.
- **Shipment**: `sales_shipments` + `shipment_lines`, numbered `SHP-` by the Shipment document series (`nextDocNumber("Shipment")`, lib/accounting/numbering.ts).
- **Customer PO number**: stored in `trade_documents.party_ref` on an SO (and on a PO it is the supplier's confirmation number).
- **Order unit vs base unit**: same as purchasing. SO `qty`/`rate` are per order unit; `orderedBaseQty` is base units; a shipment line's `qtyBase` is base units.
- **Reused counters**: on a SO line, `received_qty` means SHIPPED base quantity and `billed_qty` means INVOICED base quantity (the PO column names are reused). `invoiced_amount` on trade lines is used for Estimate progress invoicing.
- **COGS at shipment**: cost of sales is booked when goods ship, not when invoiced.

## How it works

### 1. Estimate
1. Created like a PO via `POST /api/trade-documents/estimates` (admin only). Status `Open`. Every line must name a product or service; an account-only line is refused. No delivery dates are stamped.
2. Converted (progress-invoiced) with `POST /api/trade-documents/estimates/[id]/convert` (admin only): in full, by a percentage of what remains, or by explicit per-line amounts. Repeatable until nothing remains. Each call posts a real `Invoice` through the posting engine, carrying the share of quantity that matches the share of amount (so stocked items are issued and cost of sales booked by the Invoice itself), advances each trade line's `invoicedAmount`, sets status Partial or Closed and creates a `progress_invoice` link.
3. The invoice's date is TODAY in UTC (`new Date().toISOString().slice(0,10)`), not the estimate date; correct the date afterwards if it matters.
4. Deleting the Invoice gives the invoiced amounts back and reopens the Estimate (the Invoice stores `tradeLineId` per line).
5. An Estimate can carry a project (must belong to the same customer); the project flows to the Invoice.

### 2. Sales Order
1. Created via `POST /api/trade-documents/sales-orders` (admin only), status `Open`. Checks at creation:
   - every line item must be "can be sold" (item flag, defaulting from its kind); otherwise refused by name;
   - a delivery address (`customerShipToId`): omitted = the customer's active default; empty/null = none on purpose; an id must be an ACTIVE address of THAT customer;
   - a project must belong to the customer;
   - terms (payment days, discount, Incoterm) are copied from the customer, and only the Incoterm/place may be overridden per order;
   - each order unit must be a known unit/pack type.
2. The SO list shows a commitment status (Created / Sent / Confirmed), not fulfilment stages. Fulfilment-derived stages (Late, Partly received...) and the send/reject/manual-stage workflow exist only for Purchase Orders (the workflow route returns 404 for other kinds).
3. Record the customer's own order number and confirmation with `PATCH /api/trade-documents/sales-orders/[id]/confirm` (`partyRef`, promised dates, markSent, confirmed). Any company user may do this; it moves no quantity or money.
4. `trade_documents.status` of an SO is never changed by shipping or invoicing in the code found (it stays `Open`). Use line quantities to know progress: ordered (`orderedBaseQty`), shipped (`receivedQty`), invoiced (`billedQty`).
5. SOs are never converted: `convertTradeDoc` refuses ("fulfilled via Shipping, then invoiced from the shipment").
6. The Order Production Tracker (`/accounting/trade/sales-orders/[id]`) shows linked POs, job work, manufacturing orders and shipments for one SO.

### 3. Shipment
1. `POST /api/inventory/shipping` (`postShipment`). Needs the `manufacturing` module and the inventory-posting permission. Lines: item, optional SKU, optional `soId`/`soLineId`, `qtyBase` (BASE units), optional `saleRate` per base unit, optional `taxRateId`, optional line location. Optional carrier, SCAC (2-4 letters, validated), tracking number.
2. Each item must be inventory-tracked and "can be sold" (a service cannot be shipped from stock).
3. Stock is planned FIFO by lot. A shipment may name a location to ship from; then a shortfall means "not enough HERE" and is refused naming the available quantity. Quarantine locations cannot be shipped from. With no location, FIFO draws from wherever stock is.
4. If stock is short, the plan refuses (stock never leaves from lots that do not exist).
5. Posting: Dr Cost of Goods Sold / Cr Inventory at FIFO cost, home currency, using the shipped item's posting group. Entry has source type `Shipment`. A zero-cost line posts no GL amount but still relieves stock.
6. Sale rate per line: the sent `saleRate` if provided, else the item's list price, else 0. The server does NOT read the SO line's rate or check the quantity against the SO. Over-shipping an SO is not refused by the server.
7. After posting: `shipment_lines` rows (qty, unit cost, COGS, sale rate, income account), stock movements `issue_sale`, and for each line with `soLineId` the SO line's `receivedQty` is increased by the shipped base quantity.
8. Above the org's approval threshold (`requiresApproval("shipment")`, judged on sale total) the shipment is staged, not posted (`{ pending: true }`).
9. Proof of delivery and logistics: `PATCH /api/inventory/shipping/[id]` sets delivered date (not before the ship date), carrier, SCAC, tracking. Packing (pallets/cartons with SSCC) and printable labels are under `/api/inventory/shipping/[id]/packages` and `/labels`.

### 4. Invoice from shipments
1. `POST /api/inventory/shipping/invoice` (`invoiceFromShipments`, admins only). Input: shipment ids, invoice date, optional due date, reference, memo.
2. All shipments must be the same customer and the same currency.
3. For each shipment line, the un-invoiced quantity (`qtyBase - invoicedQty`) is invoiced at the line's `saleRate` (amount = remaining x rate, 2dp). Nothing left = error "already fully invoiced". A line whose item has no income account refuses the whole invoice.
4. The Invoice names each item and is flagged `costedAtShipment`, so the posting engine does not issue stock or book cost of sales again; it posts only Dr A/R / Cr Revenue (+ tax). Quantities on the invoice lines are in base units (qty = remaining base qty, rate = sale rate per base unit).
5. If no due date is given the customer's payment terms apply.
6. Links: a per-shipment `shipment_invoice` link and one link per invoiced shipment line carrying qty and amount. Counters advanced: shipment line `invoicedQty`, SO line `billedQty`, shipment `invoicedAmount`.
7. Partial shipments and partial invoicing work naturally: ship some now, invoice what has shipped, repeat. Each invoice takes only what has not yet been invoiced.
8. The invoice appears in Receivables through the normal ledger bridge for native invoices.

### 5. Voiding and deleting
- Void a shipment (`DELETE /api/inventory/shipping/[id]`, `voidShipment`): refused if invoiced (`invoicedAmount` above half a cent or a `shipment_invoice` link) or if the stock it relieved cannot be restored. On success lots return to stock, SO line `receivedQty` is reduced, the entry is deleted (refused inside closed books).
- Deleting an Invoice made from shipments un-invoices exactly what it advanced (from the line-level links), so the shipment can then be voided. Invoices made before line links existed have none and are left unchanged.
- Delete an Estimate/SO (`DELETE /api/trade-documents/[kind]/[id]`, admins): refused when converted/Partial/Closed or when any line has shipped, billed or invoiced quantity.

### 6. Returns and credits
- Customer returns are a ledger matter: a Credit Note or Refund Receipt with "goods returned" ticked puts stock back into the lots it was sold from (net of earlier returns) and reverses cost of sale; unticked it is a price credit with no stock movement. See the ledger chapter. A shipment is never edited to record a return.

## Rules the system enforces
- An SO line item must be marked "can be sold"; an Estimate line must name an item. (lib/accounting/trade-documents.ts)
- An SO's delivery address must be an active address of the same customer; a project must belong to the same customer. (lib/customer-ship-to-server.ts, lib/accounting/trade-documents.ts)
- SOs cannot be converted to invoices; they are shipped and invoiced from shipments. (lib/accounting/trade-documents.ts)
- Estimate progress invoicing can never exceed a line's remaining amount and stops at fully invoiced. (lib/accounting/trade-documents.ts)
- Shipments ship only tracked, sellable items, only stock that exists (and, if a location is named, exists there), never from Quarantine. (lib/inventory/shipping.ts)
- A shipment with an invoice against it cannot be voided. (lib/inventory/void.ts)
- Invoicing from shipments requires one customer and one currency per invoice and only bills un-invoiced quantity. (lib/inventory/shipping.ts)
- The invoice from shipments does not issue stock or cost of sales again (`costedAtShipment`). (lib/inventory/shipping.ts)
- Delivered date cannot precede the shipment date; SCAC must be 2-4 letters. (app/api/inventory/shipping/[id]/route.ts, lib/inventory/shipping.ts)
- Creating SOs/Estimates, converting, and invoicing from shipments are admin-only; posting a shipment needs the inventory-posting permission. (app/api/trade-documents, app/api/inventory/shipping)
- Foreign-currency shipments need multi-currency enabled and a positive exchange rate. (lib/inventory/shipping.ts)

## What it reads and writes
- `trade_documents`, `trade_document_lines` (Estimate/SO; `received_qty` = shipped, `billed_qty` = invoiced, `invoiced_amount` for Estimates).
- `sales_shipments`, `shipment_lines`, `shipment_packages` (packing), `inventory_lots`, `inventory_movements`.
- `journal_entries`/`journal_lines` (shipment entry, invoice entry), `invoices` (receivables bridge), `transaction_links` (`progress_invoice`, `shipment_invoice`).
- `party_ship_to` (delivery addresses), `parties` (customer terms).
Columns: docs/bible/generated/schema.md (`### trade_documents`, `### sales_shipments`, `### shipment_lines`).

## Screens and routes
- Screens: `/accounting/trade/sales-orders`, `/accounting/trade/estimates` (`/accounting/trade/[kind]`), `/accounting/trade/sales-orders/[id]` (tracker), `/supply-chain/shipping`, `/accounting/new/Invoice`, `/invoices`.
- Routes: `/api/trade-documents/[kind]` (kinds `estimates`, `sales-orders`), `/api/trade-documents/[kind]/[id]/{confirm,convert,lines}`, `/api/inventory/shipping`, `/api/inventory/shipping/[id]`, `/api/inventory/shipping/invoice`, `/api/inventory/shipping/[id]/{packages,labels}`.

## How to match a customer invoice (or customer PO) to a sales order
1. Identify the customer (chapter 32).
2. Find the SO by the customer's own PO number (`party_ref`, compare case-insensitively and trimmed) or by our `doc_number`. Manual creation does not stop two SOs with the same customer PO number; the EDI inbound path does (same customer + same number is never created twice). If several match, ask.
3. Compare per line in BASE units: ordered `orderedBaseQty`, shipped `receivedQty`, invoiced `billedQty`. What can still be invoiced from shipments is shipped minus invoiced, per shipment line.
4. If the customer's quantity is in a pack (cartons), multiply by that line's `unitsPerOrderUnit`.
5. If goods have not shipped, there is nothing to invoice from shipments; either ship first, or (an exception) raise a plain Invoice and say so.
6. A price on the customer's document that differs from the SO rate is a question for the user; shipment invoicing uses the shipment line's `saleRate`, which comes from the shipment screen (usually the SO rate) and not from the server's reading of the SO.

## Ask the user when...
- A customer PO number matches no SO, or more than one.
- Quantities in the document are in a pack unit and the SO line has a different pack level.
- Shipped quantity differs from ordered (short ship, over-ship) and whether to close the rest.
- The user says "standing order" (no such concept).
- The invoice should be for an unshipped quantity, or in a different currency from the shipment.
- The price differs from the SO.
- Which delivery address applies when the customer has several.
- Whether a return is a price credit or goods coming back.

## Never do / the system refuses
- Never convert a Sales Order to an Invoice; ship, then invoice from shipments.
- Never invoice a shipment twice; the system only bills the remainder, but do not work around it.
- Never void a shipment that has an invoice; delete the invoice first.
- Never ship an item that is not for sale or not in stock.
- Never put cost of sales on an invoice made from shipments (it is already booked).
- Never invent a customer PO number or shipment number.

## Known gaps, not built
- No server check that shipped quantity stays within the SO, and no use of the SO line's price when shipping or invoicing; both are screen behaviour.
- SO `status` is never advanced by shipping or invoicing.
- No editing of an SO after creation (no PO/SO edit path; delete and recreate while nothing has progressed).
- No SO rejection, hold or partial-shipment status; Estimate status values `Accepted` and `Converted` exist in comments but nothing writes them.
- Returns do not reference a shipment.
- Nothing reads an uploaded or handwritten document; an agent must extract the fields and call the routes.

## Discrepancies
- CLAUDE.md "COGS at shipment" and `lib/inventory/shipping.ts`'s header comment say invoice lines carry no itemId. The code (and CLAUDE.md's EDI 810 section) now names the item and sets `costedAtShipment`; item-less invoice lines have been refused since the sales-document refactor.
- CLAUDE.md (2026-10-26) says deleting an invoice from shipments leaves the shipment stuck. `deleteDocument` now reverts it from line-level links.
- `trade_documents` schema comment lists kinds "Estimate | PurchaseOrder"; `SalesOrder` is a third kind in use.
- CLAUDE.md implies SO fulfilment reuses `receivedQty`/`billedQty`; confirmed in `postShipment` and `invoiceFromShipments`.
