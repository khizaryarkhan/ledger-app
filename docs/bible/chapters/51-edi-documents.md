---
id: edi-documents
title: EDI documents, one by one
modules: [edi, manufacturing, accounting, payables]
code: [lib/edi/edi-server.ts, lib/edi/outbound-server.ts, lib/edi/inbound-server.ts, lib/edi/inbound.ts, lib/edi/inbound-order-server.ts, lib/edi/build/*, lib/edi/x12/*, lib/accounting/edi-bill-server.ts, lib/accounting/po-supplier-server.ts]
---
# EDI documents, one by one

## What this is
Two directions. OUTBOUND: we turn one of our records (a purchase order, a confirmed sales order, a posted shipment, a posted invoice or credit note) into an X12 file and keep it. INBOUND: a partner's file is read and either records something harmless and reversible (an acknowledgement, an expected delivery, a sales-order document) or PROPOSES something for a person (a bill). The governing rule: **nothing posts to the ledger or moves stock from a file.** Code inside `lib/edi` is guarded by a test so it cannot post; the one place a bill is created lives outside it, behind a person's button.

## Vocabulary
- **Their line number**: the partner's own line number on their order, echoed back on our 855/856/810. We read it from the stored inbound 850 the Sales Order was made from; the nth `PO1` equals the nth Sales Order line.
- **Order unit vs base unit**: a line may be ordered in a pack (carton of 12); quantity on EDI is in the unit the order was placed in, converted using `units_per_order_unit`.
- **Proposal**: what the app suggests for an 810, shown for a person to accept.
- **GR/IR**: goods-received-not-invoiced clearing account; a bill from receipts clears it.
- **Run of receipts**: the oldest receipts of a PO, taken in date order.

## Summary table
| Doc | Direction | Trigger | Creates | A person must still |
|---|---|---|---|---|
| 850 | out (we are buyer) | "Send by EDI" on a PO | a kept file | deliver it (manual) and mark sent |
| 855 | out (we are seller) | "Acknowledge by EDI" on a CONFIRMED Sales Order | a kept file | confirm the SO first; deliver/mark sent |
| 856 | out | icon on a Shipping row (posted shipment) | a kept file | deliver/mark sent |
| 810 | out | "Send by EDI" on a native Invoice or Credit Note page | a kept file | deliver/mark sent |
| 997/999/TA1 | out | automatic per partner setting, or button on a received file | a kept file | deliver/mark sent |
| 850 | in (customer's order) | upload / gateway | a Sales Order DOCUMENT | confirm it, ship through Shipping |
| 855 | in (supplier's answer) | upload / gateway | confirm/decline applied at once; changes stored | decide proposed changes in Purchase Orders |
| 856 | in (supplier's ship notice) | upload / gateway | an expected delivery per order | count and receive in Receiving |
| 810 | in (supplier's invoice) | upload / gateway | a PROPOSAL only | press "Create bill" |
| 997/999/TA1 | in | upload / gateway | marks our sent file's acknowledgement | read it; fix and resend if rejected |

## How it works: outbound

### 850 purchase order (we send to a supplier)
1. Open the PO row, "Send by EDI". The check (`GET /api/edi/purchase-orders/[id]`) shows the partner and a list of problems.
2. Generate (`POST`): validate, take control number, write the file, keep it. An earlier unsent 850 for the same PO is voided as superseded.
3. Content: BEG (PO number, date), CUR, REF*11 (our account number with them), FOB (Incoterm), ITD (payment terms, discount), DTM*002 (delivery date), N1 buyer/seller/ship-to with GLN and address, PO1 lines in the ORDER unit with their part number (`VP`), GTIN for that pack level, our item code (`BP`), PID, PO4 pack content in base unit, per-line DTM when it differs, CTT, AMT*TT. (lib/edi/x12/850.ts, lib/edi/build/purchase-order.ts)
4. Ship-to is the PO's own stock location, else the organisation's default location.
5. Only native POs (`trade_documents` kind `PurchaseOrder`) with items; lines with no item are left out.

### 855 order acknowledgement (we are the seller)
- Trigger: a Sales Order that is Confirmed, with the customer's PO number (`party_ref`) set.
- Per line it echoes THEIR line, quantity, unit and price, then states one or more statuses: `IA` as ordered; `IQ` quantity differs; `IP` price differs; `DR` promised date differs from the date they asked for; `IR` the line is closed. Header type `AD` (accepted, no changes) when every line is `IA`, else `AC` (accepted with changes). (lib/edi/build/sales-order.ts)
- Refused: no customer PO number; order not confirmed; no lines; line count differs from the stored 850; the unit changed since they ordered; a unit with no EDI code.
- Marking sent stamps the Sales Order `sent_at`.

### 856 advance ship notice (we ship to a customer)
- Trigger: a POSTED shipment, every line tied to a Sales Order line.
- Structure: shipment, then per order (their PO number and date, their ship-to), then pallets, cartons (each with SSCC via `MAN*GM`), then items with THEIR line number, their part number, a GTIN, our item code and quantity in the order unit. Goods not packed are listed under the order directly. Carrier name, SCAC, tracking, package weights, batch and dates are included where known. (lib/edi/x12/856.ts, lib/edi/build/shipment.ts)
- BSN01 is `00` for a first notice and `05` (replace) once an earlier 856 for that shipment was marked sent.
- Batch and dates (`LT`, DTM 094/511/036) go on an item only when it came from ONE lot; a line from several lots is sent as one item per lot ONLY when it sits in one place and the lots add up; otherwise one item with no batch.
- Total gross weight (TD1) only when every top-level pallet/carton has a weight and all are the same kind.
- Refused: shipment not posted; a line with no Sales Order; an order with no customer PO number; lines no longer match the stored 850; unit with no EDI code or different from what they ordered; a package holding goods of two orders; a line for another customer.

### 810 invoice and credit memo (we bill a customer)
- Invoice: only a posted native Invoice MADE FROM SHIPMENTS. Each line is traced through line-level `shipment_invoice` links to the shipment line and the Sales Order line: their line number, their part number and GTIN at the ordered pack level, quantity in the order unit, price per that unit. Net, tax and total are the invoice's own register figures, so what is sent equals what was booked. `BIG07 DI`. One order puts the PO number in BIG04; several put it on each line.
- Charges and allowances: lines whose item is of the "Other Charge" kind; positive = SAC `C`, negative = SAC `A`.
- Tax type (TXI01) is the partner's setting, since the invoice stores only the tax amount.
- Credit note: sent as credit memo (`BIG07 CR`) from the credit's own lines, numbered 1 to n, at the base unit.
- Refused: not posted; no line-level links (made before they were kept, or not from shipments); the shipment lines no longer add up to the invoice net (edited afterwards); net + tax is not total; an order with no customer PO number; lines no longer match the 850; unit with no EDI code; a line for another customer; the invoice missing from the receivables register; credit notes in a foreign currency (their journal total is home currency); credit notes with no goods lines; the invoice number missing.

### Acknowledgements we send: 997, 999, TA1
- Settings: tick 997 / 999 / TA1 on the partner and each is made ready (status `generated`) for every file the partner sends; or press "Make our 997/999/TA1 for this file".
- Content: 997 and 999 answer the syntax of each received group, TA1 answers the envelope (echoes THEIR ISA control number, date, time, `A*000`).
- **Everything is accepted.** A file we stored was read in full; a file whose counts did not add up was refused and never stored. Agreeing with the CONTENT is a business answer (855, or review), never an acknowledgement.
- One live acknowledgement of each kind per received file is a database guarantee (partial unique indexes, migrations 0147 and 0150); two simultaneous requests return the same file.
- An acknowledgement is never acknowledged: a file with only FA groups gets no acknowledgement; a TA1-only file produces none automatically.
- It goes out with the same test/live flag as the file it answers; delivered like any other outbound file. (lib/edi/inbound-server.ts, lib/edi/x12/997.ts, lib/edi/x12/ack.ts)

## How it works: inbound
Every inbound file passes: read -> find partner -> store -> act on each transaction set -> save result per set (`edi_messages.result`) and overall status. Status `processed` (everything applied), `review` (at least one set needs a person), `ignored` (test file to a live partner), `error` (threw part-way; can be reprocessed). Anything not recognised is `review` with the words "files are not read yet".

### 997 / 999 / TA1 from the partner
- 997 and 999 find OUR outbound file by group control number; TA1 by interchange control number. They set `ack_status` and keep their codes in `error`. Outcome is `applied` only when accepted; otherwise `review`.
- A worse TA1 answer already on a file is never replaced by a better one. A TA1 or 997 about a file we never sent goes to review.
- TA104: `A` accepted, `E` accepted with errors, anything else rejected. TA105 notes are named only for 001, 002, 018, 025; any other code is shown as its number. (lib/edi/x12/inbound.ts)

### 855 from a supplier (answer to our PO)
- Matched by BAK03 to our PO number for that supplier.
- Goes through the SAME path as the supplier portal (`recordSupplierResponse`): **confirm and decline apply at once** (confirm stamps the PO confirmed; decline rejects it, refused if goods were already received or billed); **a revision is only stored** as a proposal for a person to accept or reject in Purchase Orders, and the PO reads "Revision proposed".
- BAK02 `RJ`/`RD` = decline; `AK, AT, AD, AC, AE, AP` = accept. Line statuses: `IA` accepted (date), `IQ/IC/IB` quantity, `DR/IS` date, `IR` cannot supply (quantity 0). A split line proposes the total and latest date and asks for review. `IP` (price change) is never applied and puts the file in review.
- Whole acknowledgement goes to review, nothing applied, when: an unknown BAK02 type, a line not on the PO, a quantity in a different unit than ordered, a bad date. A closed line's acknowledgement is skipped with a note. (lib/edi/inbound.ts)

### 856 from a supplier (their ship notice)
- One expected delivery (`source = asn`) per order named, through the same code as a typed one. Reference is the shipment ID, or `shipmentId/PO` when one notice covers several orders. It is a claim, not stock: Receiving offers "Fill from this delivery", a person counts and posts the receipt.
- BSN01 `00`/`06` records (a delivery already recorded goes to review, never a second copy); `05` replaces one not yet received; `01`/`03` cancels one not yet received. A received delivery is never changed from a file.
- Refused per order (recorded nothing for that order, review in words): PO not found for this supplier; shipment ID missing; no lines; a line number not on that PO; their `BP` disagrees with our item code on the line; no quantity; quantity unit neither the order unit nor the base unit. A closed PO line is recorded as announced with a note. (lib/edi/inbound.ts)

### 850 from a customer (their order) -> Sales Order document
- The partner must be a customer. Only `BEG01 = 00` (new order) is read; changes/cancellations go to review.
- Duplicate guard: the same customer PO number (case-insensitive) never creates a second Sales Order; the file is linked to the existing one and marked review.
- Each line needs at least one identifier that resolves exactly: their part number (`BP`, customer side), a GTIN we own (supplier-owned barcodes ignored), or our item code (`VP`). The ones that resolve must agree on item AND pack level. The unit on the line must be OUR order unit for that level (partner overrides first), quantity and price must be present.
- **One bad line refuses the WHOLE order**; nothing is created and the file goes to review with the line named.
- A price differing by more than 1% from the item's list price creates the order but flags review. No tax is set on the lines. Currency is taken as sent. Delivery address resolved from their GLN (`N1*ST` qualifier UL) or their own code; unknown ship-to refuses the order.
- Result: a Sales Order with `party_ref` = their PO number, issue date = their order date, expiry = requested delivery, memo "Received by EDI". It is NOT confirmed and moves no stock. (lib/edi/inbound-order-server.ts, lib/edi/inbound.ts)

### 810 from a supplier (their invoice) -> proposal -> bill
Upload matches against our records and stores a PROPOSAL. A person presses "Create bill" (`PATCH /api/edi/messages/[id] {action:"bill", index, taxRateId?}`), which needs BOTH `edi` and `manufacturing`, and calls the ordinary `billFromReceipts`.

**Matching rules an accountant's agent can reuse** (pure code in `lib/edi/inbound.ts`, loading in `inbound-server.ts`):
1. Find the purchase order(s): BIG04 for one; for several, each invoice line names its own PO (IT1 qualifier `PO`). Each PO must exist for THIS supplier, else refuse. An invoice naming no PO: bill it by hand.
2. The invoice number, date, and at least one line are required. Invoice currency must equal the currency the goods were received in (the PO's currency, home currency if none). Otherwise refuse.
3. Per line: the line number must be a line of that PO; if the supplier names our item code it must agree; quantity above zero; a unit price; the unit must be the line's order unit (quantity multiplied by units per order unit) or the base unit; the same PO line twice is refused.
4. Receipts considered: Posted, same supplier, same currency, containing lines of that PO. A bill from receipts bills each receipt WHOLE, so the invoice is matched to the OLDEST RUN of receipts (by date, then number) whose unbilled quantities equal the invoiced quantities line for line AND which carry nothing else unbilled. If no run matches: "bill it by hand from Receiving". If nothing is waiting: "receive the goods first".
5. With several POs each is matched to its own receipts the same way; if ANY fails nothing is proposed for ANY of them. A receipt holding lines of two POs counts the other lines as stray and is refused.
6. A unit price different from the receipt price becomes that line's invoice price: the difference goes to purchase price variance and the share still on hand into lot cost.
7. Tax: if the invoice carries tax the person chooses the tax rate when creating the bill. Charges/allowances (SAC) are NOT put on the bill; they are named so they can be posted separately. A total that does not equal goods + tax + charges is named in a note, not blocked.
8. Due date: ITD06, else invoice date plus ITD07 net days.
9. Duplicate invoice: an existing bill for this supplier with the same reference (case-insensitive) stops it ("already recorded as ...").
10. Before posting, the match is re-run against today's records and must propose the SAME receipts; otherwise refused and billed by hand. The message is claimed (`processing`) so a double click cannot post twice; `billFromReceipts` itself refuses receipts already billed. Memo is "Bill from EDI invoice N (GRN numbers)". (lib/accounting/edi-bill-server.ts)

## Rules the system enforces
- Nothing under `lib/edi` posts ledger or stock; nothing outside `lib/edi` imports the X12 writers/readers (architecture test). (lib/edi, tests/edi-x12.test.ts)
- Validation always precedes control-number allocation, so a refused file does not waste a number. (lib/edi/edi-server.ts, lib/edi/outbound-server.ts)
- Outbound files are kept with payload and sha256; regenerating voids the unsent predecessor of the same document and type. (lib/edi/outbound-server.ts)
- Outbound documents are refused, with the reason named, whenever their facts no longer match the stored inbound 850 (line count, unit); their line numbers are never invented. (lib/edi/build/*)
- Inbound unit codes are resolved exactly as our 850 wrote them (partner overrides first). (lib/edi/validate.ts)
- An inbound file's set is applied independently: one set failing does not stop others; a thrown error sets the file `error` and it may be reprocessed (every action is safe to repeat). (lib/edi/inbound-server.ts)
- Their-order data is read back from the stored 850 whose BEG03 equals the Sales Order's `party_ref`. (lib/edi/outbound-server.ts)
- Delivery reported by the gateway marks a file sent exactly as a person would. (lib/edi/gateway-server.ts)

## What it reads and writes
Writes: `edi_messages` (every file and its result), `edi_partners.next_control_no`, `trade_documents` (`sent_at` on mark sent; Sales Orders from 850), `expected_deliveries` (+ lines, packages), PO supplier responses (`po_supplier_responses`, `po_line_revisions`), and, only through a person's button, a bill (journal entry + `ap_bills`) via `billFromReceipts`. Reads: purchase orders and lines, goods receipts and lines, sales orders, shipments, `shipment_packages`, invoices, `transaction_links` (`shipment_invoice`), `item_part_numbers`, `item_identifiers`, `inventory_lots` and movements, `journal_entries.source_payload` for charge lines, `party_ship_to`. See docs/bible/generated/schema.md.

## Screens and routes
- Page `/supply-chain/edi` (Files, Partners; upload; per-file result, "Create bill", "Make our 997/999/TA1").
- Buttons: PO list (`EdiSendDrawer`), Sales Order list, Shipping list, invoice page `/accounting/transactions/[id]`.
- Routes: see chapter 50. Generation: `POST /api/edi/purchase-orders/[id]`, `/sales-orders/[id]`, `/shipments/[id]`, `/invoices/[id]` (the id is the journal entry id for invoices and credit notes). Each has a `GET` check returning `{partner, problems, messages}`; a `POST` refusal is HTTP 422 with `problems`.

## Ask the user when...
- A 810's proposal does not exist: tell the user the reason in words and ask whether to bill by hand from Receiving; do not post a bill.
- An 810 carries tax: ask which tax rate to use before "Create bill".
- The invoice total, charges or prices differ from the goods: show the note and ask before creating the bill.
- An 855 proposes quantity/date changes: they are stored; ask the user to accept or reject in Purchase Orders. Never accept for them.
- An 850 lands in review: ask which identifier to register (their part number, GTIN, ship-to) then reprocess.
- Which of several candidate receipts, POs or units is meant: never pick; the matching code refuses ambiguity too.
- Whether a rejected acknowledgement means resend: ask; a new file consumes a control number.

## Never do / the system refuses
- Never create a bill, confirm a Sales Order, record a receipt, apply a price change or accept an 855 revision on a person's behalf from EDI data.
- Never send EDI for a customer's order whose lines no longer match their 850; acknowledge or invoice by hand.
- Never mark an outbound file sent, or void one, as a shortcut; sent files cannot be voided.
- Never process a partner's test file as live, or the reverse by editing the file.
- The app refuses: a file whose envelope counts do not add up; a file larger than 2 MB; an acknowledgement of an acknowledgement; a second bill for an invoice number already billed; billing receipts already billed.

## Known gaps, not built
- No 824, no change/cancel 850 handling, no 855 whole-order reject, no 810 for invoices not made from shipments, no early-payment terms on invoices, no per-delivery-date partial 855.
- Inbound 810: no credit memos (BIG07 CR), no partial billing of a receipt, charges are not placed on the bill.
- Inbound 850: a `VP` that matches one of our SKU codes is not read (only our item code at unit level); no tax set on lines; no currency check against the customer.
- Inbound 856: item-level SSCCs without a pack level are not read.
- Credit memo, SAC and TD1 are a first cut against the common 4010 shape; some partners want negative amounts on a credit memo.
- Multi-PO inbound invoices are unit-tested but only the single-PO path was run against a development database. The old-invoice link back-fill script was not run on production.
- Nothing here was clicked through in a browser or run against a partner's test system.

## Discrepancies
- CLAUDE.md Phase 2c says invoices against several POs, credit memos and our own 997 are not built. Code: multi-PO invoices (`invoiceToBillMulti`) and our 997/999/TA1 ARE built; inbound credit memos are still not.
- CLAUDE.md Phase 2a/2b/2c "not built" lists (no 856, no 810, no outbound 997) are stale; all exist.
- CLAUDE.md Phase 3c says "No weights or carton counts, no SCAC"; code sends SCAC, package weights (MEA), TD1 total, batch and dates.
- CLAUDE.md Phase 3d says credit notes and charges/allowances are not sent; code sends credit memos and SAC charges.
- CLAUDE.md says an 850 `BEG01` other than `00` goes to review. Confirmed. It also says an 855 "confirm applies" only implicitly; the code applies confirm and decline at once and stores only revisions.
