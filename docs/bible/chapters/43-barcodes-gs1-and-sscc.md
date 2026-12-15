---
id: barcodes-gs1-and-sscc
title: Barcodes, GS1 data and SSCC pallet labels
modules: [manufacturing, edi]
code: [lib/gs1.ts, lib/barcode/code128.ts, lib/inventory/identifiers.ts, lib/inventory/identifiers-server.ts, lib/inventory/sscc.ts, lib/inventory/sscc-server.ts, lib/inventory/sscc-labels-server.ts, app/api/inventory/skus, app/api/inventory/supplier-skus, app/api/inventory/shipping/[id]/packages, app/api/inventory/shipping/[id]/labels, app/api/inventory/receiving/[id]/sscc]
---
# Barcodes, GS1 data and SSCC pallet labels

## What this is
The app stores a barcode for each packaging level of an item, validates GS1 numbers (GTIN, GLN, SSCC) so a typo is caught on entry, and can number and print pallet and carton labels (SSCC) for shipments. It can also record the SSCCs a supplier printed on delivered pallets. Scanning a barcode to fill in a receipt, and printing lot or product labels, are **not built** yet; only the data model, the validation rules and the shipment pallet labels exist.

## Vocabulary
- **GTIN**: Global Trade Item Number, the number under a product barcode. 8, 12, 13 or 14 digits (EAN-8, UPC-A, EAN-13, ITF-14). Last digit is a check digit.
- **GLN**: Global Location Number, 13 digits with a check digit; names a party or a place.
- **SSCC**: Serial Shipping Container Code, 18 digits, one per pallet or carton shipped (application identifier 00).
- **GS1 Company Prefix**: 4 to 12 digits assigned by the organisation's GS1 member office. The app validates its shape but never invents one.
- **Application identifier (AI)**: the number that tells what the following data means in a GS1-128 barcode (for example 01 GTIN, 10 batch, 17 expiry, 00 SSCC).
- **Pack level**: `unit`, `inner`, `addl_inner` (additional inner), `outer`.
- **Identifier owner**: a sales SKU (`item_skus`), a supplier link (`item_supplier_skus`), or neither (the item's own base unit).
- **Supplier batch** vs **our lot number**: the supplier's printed batch (AI 10) is `supplier_batch_no`; `lot_no` is ours and unique in the organisation.

## How it works

### Barcodes per packaging level (`item_identifiers`)
- One row per code, so "what is this code?" is a single indexed lookup. Each row has an item, an optional owner (SKU or supplier link), a scheme (`GTIN` or `OTHER`), the `code`, and its pack level.
- `classifyBarcode`: spaces and hyphens are ignored. Anything that **looks like a GTIN** (digits only, length 8, 12, 13 or 14) **must be a valid GTIN**: a bad check digit is refused with the check digit that was expected. It is never quietly filed as "other". Anything else (letters, other lengths) is kept as typed as scheme `OTHER`, up to 48 characters.
- GTINs are stored normalised to **14 digits** (left padded with zeros), so an EAN-13 and the same number as a GTIN-14 are one barcode. Display shows the shortest standard form.
- Writes go through `prepareIdentifiers` (validate, no writes) then `writeIdentifiers`. Because there are no database transactions, everything is checked first. A code not sent is left alone; an empty string clears it. Rules:
  - a code that already identifies a **different item** in the organisation is refused ("one barcode can only identify one item");
  - the same code on two levels of one owner is refused (a bag and its carton are different quantities);
  - the same GTIN on a second supplier link of the **same item** is allowed (two distributors sell one manufacturer's product);
  - a level the owner's packaging does not have cannot carry a code.
- Barcodes are entered on the sales SKU drawers and supplier-link drawers of the Products register. `item_skus.upc` is legacy and no longer read or written.
- Changing SKU or supplier-link barcodes, names and prices is allowed any time. Once documents use a SKU, the fields that decide quantity (unit, pack sizes, conversion factor) are frozen; the API names what uses them. A supplier link's supplier can never change. SKU and supplier-link writes are admin-only.

### GTIN, GLN and check digits
`gs1CheckDigit` is the standard GS1 modulo-10: weights 3,1,3,1 counted from the right of the body. `normaliseGtin` and `normaliseGln` return the stored form or an error saying what the check digit should have been. A GLN must be exactly 13 digits; a 12-digit value is a typo, not a short form. GLNs are optional on organisation, parties and locations and are stored normalised.

### GS1-128 element strings (`parseGs1`, `buildGs1`)
- `parseGs1` reads a scanner string (with group separator characters, optionally prefixed by a symbology code such as `]C1`) or the readable form `(01)09501101530003(17)261231(10)AB12`. It reports unknown AIs and bad data as `errors` rather than guessing, because mis-splitting one field corrupts all after it.
- Known AIs include 00 SSCC, 01 GTIN, 02 content GTIN, 10 batch (up to 20), 11 production date, 12 due date, 13 packaging date, 15 best before, 16 sell by, 17 expiry, 20 variant, 21 serial, 30 count, 37 count of trade items, 400 customer PO, 410 ship-to GLN, 414 location GLN, 420 ship-to postcode, 422 country of origin, 310/311/315/330 measures.
- Dates are `YYMMDD`. Day `00` means end of that month. The century uses GS1's sliding window. Dates are read from their parts and never through a JavaScript `Date` ("a date is a date").
- `buildGs1` puts fixed-length AIs first and variable ones last, with a separator only between variable ones; it **throws** on invalid input (bad check digit, characters a GS1 barcode cannot carry, batch longer than 20) because a label that fails to scan at the customer's dock is worse than one never printed.
- **Neither function is called by any screen or route today** (only unit tests and the library itself). They are the foundation for lot labels and scan-to-receive.

### Lot GS1 fields
A lot carries the GS1 fields beside the expiry: `supplier_batch_no` (AI 10), `production_date` (AI 11), `best_before_date` (AI 15), `expiry_date` (AI 17). They are captured on the receiving screen when stock arrives; scanning to fill them is not built.

### SSCC: numbering
- Set once in Settings, Company: the **GS1 Company Prefix** and the extension digit (0 to 9). Next serial is stored on the organisation (`sscc_next_serial`).
- SSCC = extension digit + company prefix + serial reference (so prefix plus serial reference together are 16 digits) + check digit. A longer prefix leaves fewer serials (10 to the power of 16 minus prefix length). When the serial no longer fits the app **refuses** rather than wrapping round ("ask your GS1 office for another prefix").
- Allocation is one atomic `UPDATE ... RETURNING` on the counter, so concurrent packers never receive the same number. The counter only goes up: an SSCC from a removed package, or from a save that then failed, is **never re-used**. Everything is validated before a serial is taken, so a refusal does not waste one.
- No prefix set means packing is refused with "Set your GS1 Company Prefix first".
- A unique index per organisation on the SSCC stands behind the counter. If it is ever hit, the app says the counter is behind the codes already issued and asks the user to contact support.

### SSCC: packing a shipment
- Shipping list, package icon: add pallets and cartons to a **posted** shipment. A package is a pallet, or a carton optionally sitting on a pallet, **one level deep only** (a carton on a pallet cannot itself contain a package).
- A package holds quantities of the shipment's lines in the item's **base unit**, never more than the line shipped minus what is already packed (checked per line). An optional gross weight in kg (positive, three decimals).
- Packing moves no stock and posts nothing. A shipment that was reversed cannot be packed more.
- Removing a pallet that still has cartons on it is refused; remove the cartons first. An SSCC removed is never re-issued.
- If saving the contents fails after the package row was created, the empty package is removed (the SSCC is still consumed).

### SSCC: shipment labels
- `GET /api/inventory/shipping/[id]/labels` returns, for each package: who ships it (organisation name and address), who receives it, order references, the SSCC, parent pallet SSCC, contents with base quantities and units. The delivery address is the sales orders' customer delivery address, and only when **every order on the shipment names the same one**; otherwise it is left off rather than guessed.
- The label page is `/print/shipment-labels/[id]`: 4 x 6 inch, one label per package, a human-readable `(00)` number and a GS1-128 barcode drawn in-house (`lib/barcode/code128.ts`, subset C, FNC1 first, "00" plus the 18 digits as one symbol). The encoder's pattern table is guarded by tests (count, width sums, parity, uniqueness, encode/decode round trip). It has been read by a real scanner app from a screen once; a **printed** label has not been scan-tested. Print at 100% and scan before a customer depends on it.

### SSCC: recording a supplier's pallet labels on a receipt
`/api/inventory/receiving/[id]/sscc` records the supplier's SSCCs, typed or scanned. Accepted forms: 18 digits, `(00)` plus 18, or `00` plus 18; spaces ignored. The check digit must be right, otherwise refused as "mistyped or misread". The same SSCC twice on one receipt is refused. Recorded SSCCs are matched against an announced expected delivery (matched, not scanned yet, not on the delivery); that matching is described with expected deliveries and EDI.

## Rules the system enforces
- A GTIN-shaped code must pass its check digit or it is refused; it is never filed as a non-GS1 code. (lib/inventory/identifiers.ts `classifyBarcode`)
- GTINs are stored as 14 digits. (lib/gs1.ts `normaliseGtin`)
- One code identifies one item in the organisation; the same code may sit on several supplier links of the same item; the same code cannot be on two levels of one owner. (lib/inventory/identifiers-server.ts `prepareIdentifiers`)
- A GLN is exactly 13 digits with a valid check digit. (lib/gs1.ts `normaliseGln`)
- An SSCC always has 18 digits and a valid check digit when typed, scanned or built. (lib/inventory/sscc.ts `normaliseSscc`, `buildSscc`)
- SSCC serials are allocated atomically, only ever increase, and are never re-used; a serial that no longer fits the prefix is refused, not wrapped. (lib/inventory/sscc-server.ts `allocateSscc`, lib/inventory/sscc.ts `buildSscc`)
- Packing needs a GS1 Company Prefix and a posted shipment, is one pallet level deep, and cannot exceed what each line shipped. (lib/inventory/sscc.ts `preparePackage`, lib/inventory/sscc-server.ts)
- A pallet carrying cartons cannot be removed. (lib/inventory/sscc-server.ts `removeShipmentPackage`)
- The label's delivery address is shown only if all orders on the shipment agree on it. (lib/inventory/sscc-labels-server.ts)
- A SKU's pack sizes freeze once documents use it; barcodes stay editable. (app/api/inventory/skus/route.ts)
- Barcode, SKU and supplier-link writes are admin-only. (app/api/inventory/skus/route.ts, supplier-skus/route.ts)

## What it reads and writes
Tables: `item_identifiers`, `item_skus`, `item_supplier_skus`, `inventory_lots` (GS1 lot fields), `organisations` (`gs1_company_prefix`, `sscc_extension_digit`, `sscc_next_serial`, address and country code), `shipment_packages`, `shipment_package_lines`, `goods_receipt_packages`, `sales_shipments`, `shipment_lines`, `trade_documents` and `party_ship_to` (label address). Columns are in generated/schema.md.

## Screens and routes
Pages: `/accounting/products` (barcodes on SKU and supplier-link drawers), `/supply-chain/shipping` (package icon), `/print/shipment-labels/[id]`, `/supply-chain/receiving` (pallet SSCC capture), `/settings/company` (prefix and extension digit).
Routes: `/api/inventory/skus`, `/api/inventory/supplier-skus`, `GET,POST,DELETE /api/inventory/shipping/[id]/packages`, `GET /api/inventory/shipping/[id]/labels`, `GET,POST,DELETE /api/inventory/receiving/[id]/sscc`.

## Ask the user when…
- A scanned or typed barcode fails its check digit: ask them to re-read the label. Do not "fix" the last digit.
- A barcode is refused as already belonging to another item: ask which item it truly belongs to; the same product may have been created twice.
- Before packing: ask whether the organisation has a GS1 Company Prefix (it comes from a GS1 office, not from us), and which orders go on which pallet.
- A shipment covers several customer delivery addresses, so the label has no address: ask whether to split the shipment per customer.
- A carton must go inside another carton: the system supports only pallet then carton; ask how to restructure.
- A supplier pallet label has a number that is not 18 digits, or is a different barcode type (a GTIN, not an SSCC): ask what the label actually shows.

## Never do / the system refuses
- Never invent a GS1 Company Prefix, a GTIN or an SSCC, and never "repair" a check digit.
- Never re-use an SSCC. Never assign the same barcode to two items.
- Never file a GTIN-shaped code as a non-GS1 barcode to get round a bad check digit.
- Never pack more than the shipment shipped, and never pack a reversed shipment.
- Never claim a scanned label works in production: a printed label has not been scan-tested.

## Known gaps, not built
- No lot or product label printing. `buildGs1` produces the data string but no screen uses it.
- No scan-to-receive: `parseGs1` is not wired to receiving, the mobile app, or any API.
- No way to allocate our own GTINs for finished products; GTINs are entered, not generated.
- No serial numbers per unit.
- Labels are 4 x 6 inch only; no other sizes.
- A printed SSCC label was not scan-verified.
- Supplier-pallet SSCCs on a receipt are recorded but not turned into lot data.

## Discrepancies
- CLAUDE.md says the GS1 foundation is "groundwork for printing labels and mobile scan". Confirmed in code: `parseGs1` and `buildGs1` have no callers outside `lib/gs1.ts`. Treat scan and lot-label features as absent.
- CLAUDE.md lists "GS1 company prefix on the org to allocate GTINs for our own finished products" as a next step. The prefix exists on the organisation but only the SSCC allocator uses it.
