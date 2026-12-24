---
id: parties-and-master-data
title: Parties (customers, suppliers, employees) and trading master data
modules: [receivables, payables, accounting, manufacturing, edi]
code: [lib/party-terms.ts, lib/party-customer-fields.ts, lib/party-edi-server.ts, lib/party-contacts-server.ts, lib/customer-ship-to.ts, lib/customer-ship-to-server.ts, lib/inventory/part-numbers.ts, lib/inventory/part-numbers-server.ts, lib/inventory/sourcing.ts, lib/inventory/references.ts, app/api/parties, app/api/payables/suppliers, components/party-drawer.tsx, components/quick-add.tsx]
---
# Parties and trading master data

## What this is
A "party" is a business or person we trade with. Customers and suppliers live in ONE physical table, `parties`, told apart by `party_type` ('customer' | 'supplier'). The older names `customers` and `ap_suppliers` are database VIEWS over that table, so existing queries against them still work. Employees are a separate table (`employees`), not parties. Trading terms, contacts, delivery addresses, part numbers and sourcing rules hang off parties and items and are what an agent uses to decide who a name on a document is and how to read its units and numbers.

## Vocabulary
- **Customer / supplier / employee**: customer = someone we invoice; supplier (also "vendor", `partyType: "Vendor"` on documents) = someone we buy from; employee = a name list (expense claims), unrelated to the HR/timesheet "people" in the Resources module.
- **Source**: `native` (created here) or `qbo` / `xero` / `sage` (synced from the accounting system). Customers have no `source` column; native means no `qbo_id` and no `xero_id`.
- **Code**: a customer's unique short code. Native customers without one get `NAT-<timestamp>`.
- **Terms**: payment days (`payment_terms`, default 30), optional early-payment discount (percent + days), default Incoterm + named place, "our account number" (the number the party knows us by).
- **Delivery address / ship-to** (`party_ship_to`): where a customer takes delivery. `code` is the CUSTOMER's name for the place; `gln` its GS1 location number.
- **Supplier contact** (`party_contacts`): who handles orders, accounts, logistics, quality, EDI. NOT the collections `contacts` table.
- **Part number** (`item_part_numbers`): a partner's code for one of our items at one pack level. Side `supplier` (their code on our PO) or `customer` (their code for what we sell them).
- **Sourcing policy** (`ap_items.sourcing_policy`): `restricted` (only linked suppliers) or `open` (anyone).
- **Supplier link** (`item_supplier_skus`): the commercial record of one item from one supplier: their unit, packs, price, lead time.
- **GLN**: 13-digit GS1 location number with check digit.

## How it works

### The parties table
- Customer-only fields: `code`, `risk_rating` (Low / Medium / High), `status` (Active / On Hold / Inactive), `credit_limit`, `payment_method`, `country_id` (the org's own country list), `company_name`, `chase_by_project`, rep/region/collection owner.
- Supplier-only fields: `display_name`, `lead_time_days` (default supplier lead time when the item link has none). `lead_time_days` is on `parties` only, not in the `ap_suppliers` view, so routes read and write it on `parties`.
- Shared: name, email, phone/mobile, website, tax number, notes, structured address (street, line 2, city, state, postcode), `country` (name) and `country_code` (ISO), `gln`, `currency`, `payment_terms`.
- A supplier's status is Active, Inactive (or Suspended through the payables route). A customer's `On Hold` is set only through the customer fields.

### Creating and editing
- `POST /api/parties/[type]` (`type` = customers | suppliers | employees) creates a NATIVE record. Any org user may create or edit a customer (collectors add them); suppliers and employees are admin-only; delete is admin-only.
- Name is required. Currency: if none is sent, the org's home currency; BUT when the org has multi-currency on, it is left blank ("not set") and locks to whatever the party's first real transaction uses. A customer PATCH with a blank currency leaves the column alone. A supplier's currency, once set, cannot be changed through the payables route (every document and item price is in it).
- Customer `country`: stored as `countryId` (the org list) AND the name in `country`; ISO code resolved in order: explicit pick, the list entry's code, then the name.
- The shared drawer `components/party-drawer.tsx` is the ONLY customer/supplier form. "Add new customer/supplier" inside a document opens that same drawer (it auto-selects the new record). The old thinner quick-add forms for customers, suppliers and items no longer exist; `quick-add.tsx` only creates accounts, tax rates, classes and locations.
- Synced orgs: QBO/Xero sync inserts and updates rows (`source` qbo/xero). Do not edit synced parties and expect it to flow back.

### Terms
- Payment terms (net days), discount (percent above 0 and below 100 with at most 2 decimals, AND days 1-3650, both or neither; days must be before the net terms) and Incoterm (ICC 2020: EXW, FCA, CPT, CIP, DAP, DPU, DDP, FAS, FOB, CFR, CIF; a term needs its named place and a place needs a term) are validated together after merging with what is stored. (lib/party-terms.ts)
- When a PO, SO or Estimate is created these are COPIED onto the document (`payment_terms_days`, `discount_*`, `incoterm*`); later party edits never rewrite it. Only the Incoterm can differ per order. A bill from receipts with no due date uses the supplier's payment terms; an invoice from shipments uses the customer's.

### Contacts and delivery addresses
- Supplier contacts: `/api/parties/suppliers/[id]/contacts[/id]`, admin-only writes. Need a name and at least one of email or phone; roles purchasing, accounts, logistics, quality, edi, other; one primary per supplier.
- Customer delivery addresses: `/api/parties/customers/[id]/ship-to[/id]`, any org user. One default per customer, one `code` per customer (case-insensitive) and one GLN per customer (unique). The first active address becomes the default; deactivating the default promotes nothing. An address a sales order uses cannot be deleted; it is set Inactive. `findShipTo` matches an inbound identifier by GLN first, then the customer's own code, exact match only.

### Part numbers (cross-references)
- Stored per partner, per item, per PACK LEVEL (unit / inner / additional inner / outer). A supplier part number sits on a supplier link level; a customer part number sits on the base unit or on a sales SKU level.
- The code is compared after trimming, collapsing spaces and upper-casing; hyphens and dots are kept (`AB-100` is not `AB100`). A code is unique per partner and side, so one partner code can mean only one item and pack. The same code for two levels of one owner is refused.
- A document line uses the part number of the level it is ordered at and never falls back to the unit's number.
- `resolvePartNumber(org, party, side, code)` is the exact lookup an inbound document match uses.
- Legacy columns `item_supplier_skus.supplier_sku` and `item_code_by_supplier` are no longer written.
- Bulk import of customer part numbers: preview then save, admins only; an item is matched by exact name (case/space-insensitive), a SKU by code or name; none or several matches is an error for that line.

### Supplier sourcing and links
- `restricted` items may only be bought on PO / Bill / Expense lines from suppliers linked in `item_supplier_skus`; `open` items from anyone, in the base unit, with NO pack configuration. New tracked items default to restricted; services and non-inventory to open.
- The link holds the supplier's unit (`supplier_uom`), optional inner/outer pack sizes and types, a `conversion_factor` (base per supplier unit, needed when units are of different kinds), the price as quoted (`quoted_price` at `price_basis` unit/inner/outer), the supplier's currency, lead time, minimum order and `is_preferred` (one per item, database-enforced).
- Prices are quoted per ONE supplier unit; a line's rate per order unit is derived through the base unit so every pack level reconciles. A supplier's price is only defaulted on a document whose currency equals the link's currency.
- A Purchase Order, Bill or Expense form lists the items its supplier is not linked to under "Not linked to <supplier> yet". Choosing one opens the link drawer for that supplier, and once saved the item goes on the line with the price and packs just entered. Linking is an admin action (`POST /api/inventory/supplier-skus`).
- Once a document uses a link, the fields that decide quantity (unit, pack sizes, conversion factor) are frozen; names, price, lead time and barcodes stay editable. A link's supplier never changes.
- Item names are unique per organisation, ignoring case and spacing.

### Deleting and deactivating
- Delete is refused while anything depends on the party: posted transactions (journal lines naming it), estimates/orders, and for customers invoices and shipments, for suppliers goods receipts. The message names the counts. Use status Inactive instead.

## Finding the right party from a name on a document (agent procedure)
1. Search active parties of the right type by name, `display_name` (suppliers), `code` (customers), email and tax number. Match case-insensitively, ignoring punctuation and legal suffixes (Ltd, Limited, LLC), but never accept a fuzzy match silently.
2. Use stronger evidence when present: tax/VAT number, GLN, email domain, the supplier's account number with us (`our_account_number`), or part numbers that already belong to one supplier.
3. The system does NOT stop two parties with the same name (only customer `code` is checked for duplicates), and synced orgs often hold the same business twice (a synced row and a native row). Look for both and prefer the one already used on recent documents of the same kind.
4. A document may name a customer's PROJECT or sub-customer; projects belong to exactly one customer (`projects.customer_id`).
5. A name that is a person versus a company may be stored in `first_name`/`last_name` or `company_name`.
6. If two or more candidates remain, or none, ask the user. Offer the candidates with code, email and currency.

## Rules the system enforces
- A party needs a name; a customer code must be unique within the org (409 otherwise). (app/api/parties/[type]/route.ts)
- Customer risk must be Low/Medium/High; status Active/On Hold/Inactive; credit limit a number of zero or more; country id a valid uuid of this org's list. (lib/party-customer-fields.ts)
- GLN must be 13 digits with a valid GS1 check digit; ISO country code must be a real ISO 3166-1 code. (lib/party-edi-server.ts, lib/gs1.ts)
- Discount needs percent and days together, before the net terms; an Incoterm needs its place and vice versa. (lib/party-terms.ts)
- Supplier contacts need a name and a way to be reached; email must look like an email; roles come from a fixed list. (lib/party-terms.ts)
- A delivery address has a name; an inactive address cannot be default; codes cannot contain control characters. (lib/customer-ship-to.ts)
- A customer's lead-time default must be a whole number of days 0-3650. (app/api/parties/[type]/route.ts)
- A sales order can name only an ACTIVE delivery address of its own customer. (lib/customer-ship-to-server.ts)
- A partner part number (up to 48 characters, no control characters) maps to one item and pack level per partner and side. (lib/inventory/part-numbers.ts, lib/inventory/part-numbers-server.ts)
- A restricted item can only be ordered/billed from a linked supplier; an item that cannot be purchased (WIP, or "can be purchased" off) fails first. (lib/inventory/sourcing.ts)
- Deleting a party in use is refused. (lib/inventory/references.ts)
- Only admins create or edit suppliers and employees, contacts and part numbers; any org user may create/edit a customer and its delivery addresses. (app/api/parties)

## What it reads and writes
- `parties` (+ views `customers`, `ap_suppliers`), `employees`, `party_contacts`, `party_ship_to`, `item_part_numbers`, `item_supplier_skus`, `item_skus`, `item_identifiers` (barcodes), `countries`, `projects`, `reps`, `regions`.
- Terms copied into `trade_documents`; supplier currency and terms read by postings.
Columns: docs/bible/generated/schema.md (`### parties`, `### party_contacts`, `### party_ship_to`, `### item_supplier_skus`, `### item_part_numbers`).

## Screens and routes
- Screens: `/customers`, `/payables/suppliers`, `/projects`, `/accounting/parties/employees`, `/accounting/products`. `/accounting/parties/customers` and `/suppliers` redirect to the first two.
- Routes: `/api/parties/[type]` and `/api/parties/[type]/[id]`, `/api/parties/[type]/[id]/contacts`, `/api/parties/[type]/[id]/ship-to`, `/api/payables/suppliers`, `/api/customers/[id]` (read and inline edits only; customers are created through `/api/parties`), `/api/inventory/supplier-skus`, `/api/inventory/customer-part-numbers`.

- A project's own page, `/projects/[id]`, has tabs Transactions (`/api/projects/[id]/transactions`), Invoices, Timeline, Audit and Contacts, and opens each invoice's PDF. (app/(app)/projects/[id]/page.tsx)

## Ask the user when...
- The name matches several parties or none, or a synced and a native copy both exist.
- The document is in a currency different from the party's set currency.
- A supplier or customer on a document has no record yet: create it (supplier creation needs an admin) or is it a one-off?
- A part number or GLN on the document matches a different party than the name does.
- Payment terms on the document differ from the party's stored terms.
- The delivery address does not match any stored address of the customer.

## Never do / the system refuses
- Never delete a party with history; set it Inactive.
- Never change a supplier's currency once set.
- Never create a duplicate party without asking; the system will not stop you.
- Never enter a GLN or part number without its check/pack level; never guess a pack level.
- Never edit a synced party expecting a push to QuickBooks/Xero.
- Never reuse a customer code.

## Known gaps, not built
- No name-duplicate protection for parties and no merge tool.
- Contacts are suppliers-only (customers use the collections contacts).
- Customers have no `source` column, so "native" is inferred from missing provider ids.
- Part numbers and delivery addresses are not shown on every printed document or reopened order form.
- No tax-number validation beyond length (64 characters).

## Discrepancies
- CLAUDE.md says Customer/Supplier quick-add uses a thinner form; the code has removed that and opens the real `PartyDrawer` (the kinds `QuickAdd` still supports are accounts, tax, class, location).
- CLAUDE.md's section on `POST /api/customers` says it is deleted; confirmed: customers are created via `/api/parties/customers`. A separate rich `/api/payables/suppliers` route also exists (list with aggregates, supplier-only currency lock).
- CLAUDE.md (supplier sourcing section) says all existing items got links in migration 0090; this does not apply to items with no purchase history, which stay unlinked by design.
- The schema comment on `purchase_orders.approval_status` and trade documents lists fewer values than are used; trust the code paths named in chapter 30.
