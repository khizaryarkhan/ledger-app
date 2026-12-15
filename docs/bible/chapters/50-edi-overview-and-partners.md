---
id: edi-overview-and-partners
title: EDI overview and trading partners
modules: [edi, manufacturing]
code: [lib/edi/partner.ts, lib/edi/edi-server.ts, lib/edi/validate.ts, lib/edi/x12/envelope.ts, lib/edi/x12/read.ts, lib/inventory/uom.ts, lib/countries.ts, lib/party-edi-server.ts, app/api/edi/_shared.ts, app/api/edi/partners, app/api/edi/messages, components/edi-console.tsx]
---
# EDI overview and trading partners

## What this is
EDI here means exchanging purchase orders, order acknowledgements, ship notices, invoices and acknowledgements with a trading partner as X12 files (an old, strict, text format that big retailers and suppliers require). Each organisation (tenant) connects to its OWN partners; the app generates the files, keeps every one with its raw text, and reads the files partners send back. It is an opt-in module (`edi`) that an admin of Prime Accountax switches on per organisation. Nothing in the EDI code posts to the ledger or moves stock: a person always makes the accounting step (see chapter 51).

## Vocabulary
- **Partner / partner profile** (`edi_partners`): one record per supplier or customer (a `parties` row) saying how we trade files with them. One profile per party.
- **Interchange / ISA / IEA**: the outer envelope of one file. One file = one interchange. **Control number** = the envelope's serial number.
- **GS/GE**: a functional group inside the interchange. **ST/SE**: one transaction set (one document, e.g. one 850).
- **850** purchase order. **855** PO acknowledgement. **856** advance ship notice (ASN). **810** invoice (also credit memo). **997 / 999 / TA1** acknowledgements (see chapter 51).
- **Qualifier + ID**: how each side is named on the envelope (for example qualifier `ZZ`, ID `ACME`). Four values: our qualifier/ID, their qualifier/ID.
- **Test vs live**: ISA15 is `T` or `P`. A partner is `test` or `live`.
- **Transport**: how a file physically travels: `manual`, `sftp`, `as2`.
- **Gateway**: the small server that carries SFTP/AS2 files (chapter 52). `gatewayRef` is the partner's name on that gateway.
- **GLN**: 13-digit GS1 location number. **GTIN**: GS1 product barcode number. **SSCC**: 18-digit GS1 pallet/carton label number.
- **Their part number (BP/VP)**: partner's own code for one of our items at one pack level (`item_part_numbers`). On OUR outbound 850, X12 `VP` carries the SUPPLIER's number and `BP` our item code; on an INBOUND 850 from a customer the meaning flips (`BP` = their number, `VP` = our code).
- **Review**: status/outcome meaning "a person must look". Not an error.

## How it works
1. **Switch on the module**: an admin enables `edi` for the organisation. Without it every `/api/edi/**` route and the gateway routes refuse (`lib/modules.ts`, `lib/modules-server.ts`). Screen: Supply Chain, then EDI (`/supply-chain/edi`).
2. **Prepare master data** (these are the usual reasons a file is refused):
   - Our company name (Settings, Company) and, if used, our GLN and address.
   - The partner party: name, optional GLN, ISO country code, structured address, "our account number with them" (`parties.our_account_number`), payment/discount terms and Incoterm.
   - Part numbers per pack level on the supplier link (suppliers) or on the item (customers), GTINs on the item, EDI unit codes (automatic, see rules).
   - For customers: delivery addresses (`party_ship_to`) with GLN or their own site code, because inbound orders name a ship-to.
3. **Create the partner profile** (admin only): choose the party, mode, X12 version (`004010` or `005010`), the four ID values, which documents we send (`docsOut`), whether a part number / GTIN is mandatory, tax type for invoices, per-partner unit-code overrides, and the transport. A new CUSTOMER partner defaults to sending `855, 856, 810`; a new SUPPLIER partner defaults to `850` only. (lib/edi/edi-server.ts)
4. **Start in test mode.** Files are stamped test (`ISA15 = T`) unless the profile is `live`. Move to live only when the partner's own test system accepted our files.
5. **Send** by pressing the relevant button (PO row, Sales Order row, Shipping row, invoice page). The app validates everything BEFORE taking a control number, builds the X12, and KEEPS the file (`edi_messages`, status `generated`).
6. **Deliver**: with `manual` transport a person downloads the file, delivers it through the partner's portal/mailbox/SFTP, and presses "Mark sent". With `sftp`/`as2` the gateway courier claims and delivers it and the app marks it sent (chapter 52).
7. **Receive**: with `manual` a person uploads the partner's file (Files, "Upload a received file"); with `sftp`/`as2` the courier posts it. Both go through the same code, `receiveEdiFile`.

### Message status
`edi_messages.status`: outbound `generated` -> `sent` (or `void`); inbound `received` -> `processed` | `review` | `ignored` | `error` (and transiently `processing` while a bill is being created). `ack_status` on an outbound file says what the partner's 997/999/TA1 answered: `accepted`, `accepted_with_errors`, `partially_accepted`, `rejected`.

### Control numbers
Each partner has one counter, `edi_partners.next_control_no`, taken with a single atomic `UPDATE ... RETURNING`. ISA13 = GS06 = that number; ST02 is `0001`. A number is only taken AFTER validation passes, and is never reused (a voided file keeps its number). The database also holds a unique index on (partner, direction, interchange number). Maximum is 999,999,999.

## Rules the system enforces
- Only X12 is supported; version must be `004010` or `005010`; mode must be `test` or `live`. (lib/edi/partner.ts)
- ID qualifier must be one of the listed codes (01, 08, 09, 12, 14, 16, 20, 27, 28, 29, 30, 33, ZZ). Our/their interchange ID is 1 to 15 characters with no `* ~ > ^ |` or control characters; GS application IDs are optional, 2 to 15 characters, and default to the interchange ID. (lib/edi/partner.ts, lib/edi/edi-server.ts)
- Documents we can send are exactly `850, 855, 856, 810, 997, 999, TA1`. (lib/edi/partner.ts)
- `requirePartNumber` defaults to ON, `requireGtin` to OFF; tax type (TXI01 on invoices) must be one of ZZ, VA, GS, ST, LS, CT and defaults to ZZ. (lib/edi/partner.ts)
- Unit overrides map OUR unit (or pack type) to THEIR 2-character X12 code (letters/digits, max 100 entries) and are checked BEFORE the standard table. (lib/edi/partner.ts, lib/edi/validate.ts)
- Unit codes: every unit and pack type has an X12 355 and a UN/ECE code read from the published lists; where no exact code exists the value is null with a note (X12 has none for teaspoon, cup, sachet, keg; UN/ECE none for can) and sending refuses rather than substitute. `order_uom` stores the generic `pack` for an unnamed pack level. (lib/inventory/uom.ts)
- Countries: all 249 ISO 3166-1 codes; a name matches only exactly or by an explicit alias; a party's code resolves explicit pick, then the org's own country-list code, then its name. (lib/countries.ts, lib/party-edi-server.ts)
- GLN must be 13 digits with a valid GS1 check digit; it can be held on the organisation, parties and stock locations. (lib/party-edi-server.ts, lib/gs1.ts)
- Before an outbound file gets a control number, the order must have a number and date, buyer and supplier names, at least one item line; each line needs quantity above zero, a price not negative, an exact unit code, and the partner's required identifiers; if neither their part number, a GTIN nor our item code exists the line is refused. (lib/edi/validate.ts)
- Dates are sliced from `YYYY-MM-DD`, never parsed as a Date; element text is cleaned to plain ASCII with separators removed; a state longer than 2 characters is dropped rather than truncated. (lib/edi/x12/envelope.ts, lib/edi/build/purchase-order.ts)
- Editing a partner keeps unsent fields and re-validates the whole result. (lib/edi/edi-server.ts)
- A partner that has exchanged any file cannot be deleted; it must be switched off (`enabled = false`). A switched-off partner blocks generating files and generating acknowledgements, but a file it sends is still stored. (lib/edi/edi-server.ts, lib/edi/inbound-server.ts)
- Who may do what: any org user with the module can READ partners, files and the "can this go by EDI" check; "operate" (generate, mark sent, void, upload, make acknowledgements, create bill) needs the right to post inventory transactions; creating, editing, deleting a partner and managing gateway credentials needs an org admin. (app/api/edi/_shared.ts)
- Transport `manual`: gateway reference forced to null. `sftp` or `as2`: a gateway reference (letters, digits, `.`, `_`, `-`, up to 64) is required; passwords, keys and certificates live on the gateway, never in the app. (lib/edi/partner.ts)
- A sent file can never be voided (it has left the building): send a change or cancellation instead. A not-yet-sent file can be voided; generating a newer file for the same document voids the waiting one as "Superseded". (lib/edi/edi-server.ts, lib/edi/outbound-server.ts)
- Marking a PO or Sales Order file sent stamps the order's `sent_at` (first send only). (lib/edi/edi-server.ts)
- Every generate, sent, void and receive writes an audit event (`edi_generated`, `edi_sent`, `edi_voided`, `edi_received`). (lib/edi/edi-server.ts, lib/edi/inbound-server.ts)
- AI connections cannot see or send EDI: `/api/edi` is on the MCP deny list. The PAX Console agent should treat EDI files and partner profiles as off limits for tool calls. (lib/mcp/policy.ts)

## Inbound identification (how a received file finds its partner)
- The partner is the one whose profile `receiverId` equals the file's ISA06 (their ID) AND whose `senderId` equals the file's ISA08 (our ID), compared case-insensitively and trimmed. The qualifiers are NOT compared. No match: the file is refused with the IDs named and nothing is stored. (lib/edi/inbound-server.ts)
- A file is read on the separators its own ISA declares; any envelope whose SE/GE/IEA counts or control numbers do not add up is refused and never stored; one interchange per file; maximum 2 MB. (lib/edi/x12/read.ts, lib/edi/inbound-server.ts)
- Duplicate guard: the same partner plus the same interchange number received twice is a no-op that returns the first result (`duplicate: true`). A partner that reuses an interchange number for a different file will therefore have the second one swallowed. (lib/edi/inbound-server.ts)
- A TEST file (ISA15 = T) from a partner set to `live` is stored and ignored. The opposite (a live file to a partner in `test` mode) is NOT ignored by the code. (lib/edi/inbound-server.ts)

## What it reads and writes
Tables (see docs/bible/generated/schema.md): `edi_partners`, `edi_messages` (every file in and out with payload and sha256), `edi_gateways` (chapter 52). Also reads `parties`, `party_ship_to`, `party_contacts`, `item_part_numbers`, `item_identifiers`, `item_supplier_skus`, `stock_locations`, `trade_documents`/`trade_document_lines`, `organisations`. EDI foundations on other tables: `parties.gln/country_code/our_account_number/discount_*/incoterm*`, `stock_locations` address and GLN, `organisations.gln/gs1_company_prefix`.

## Screens and routes
- Page: `/supply-chain/edi` (partners, files, upload, gateway status). "Send by EDI" actions sit on the PO list, Sales Order list (acknowledge), Shipping list (ship notice) and the native invoice page (invoice).
- Routes: `GET,POST /api/edi/partners`, `DELETE,PATCH /api/edi/partners/[id]`, `GET /api/edi/messages`, `GET,PATCH /api/edi/messages/[id]` (`?download=1`; PATCH actions `sent`, `void`, `reprocess`, `ack`, `bill`), `POST /api/edi/inbound`, `GET,POST /api/edi/purchase-orders/[id]`, `/sales-orders/[id]`, `/shipments/[id]`, `/invoices/[id]`, `GET,POST /api/edi/gateways`, `DELETE /api/edi/gateways/[id]`.

## Ask the user when...
- Which supplier/customer a new partner profile is for, and whether they are a supplier or a customer (changes default documents).
- The partner's four interchange values and the X12 version: these come from the partner's implementation guide; never invent them.
- Whether to go live. Never switch `mode` to `live` on your own.
- Which unit code the partner wants when a unit has no standard code (teaspoon, cup, sachet, keg, can).
- A file arrives and no partner matches: ask whether the partner profile is missing or its IDs are wrong.
- Their part numbers or GTINs are missing: ask which values to record; do not use our item code as a substitute for a required partner part number.

## Never do / the system refuses
- Do not create, edit, delete or switch a partner live without an admin's explicit instruction.
- Do not mark a file sent unless it has actually been delivered (manual transport): that stamps the order as sent.
- Do not void or regenerate a file to "fix" a partner-side rejection without telling the user: a new control number is consumed each time.
- Never put passwords, keys or certificates into a partner profile (the app refuses to hold them).
- The system never guesses a unit code, a partner part number, a line number or a ship-to; it refuses and names the line.

## Known gaps, not built
- Only X12. No EDIFACT/UN-EDIFACT, no VAN, no plain HTTP/API partners (gateway speaks SFTP and AS2 only).
- No 824 (application advice), no negative 997/999 (a file we would reject is never stored), no change/cancel orders (inbound 850 with BEG01 not `00` goes to review), no whole-order reject (855 `RJ`) outbound.
- The partner screen (`components/edi-console.tsx`) does not expose transport or gateway reference; those are set through the API. Gateway credentials also have no screen.
- Not clicked through in a browser; not checked against any real partner's implementation guide (segments are a first cut; anything partner-specific should go in the profile, not in code).
- A partner-set "contacts" role of EDI exists on `party_contacts` but nothing in EDI reads it.

## Discrepancies
- CLAUDE.md (Phase 1 section) says `docs out (850 only for now)` and "the partner screen offers suppliers only". Code: `EDI_DOCS_OUT` is `850, 855, 856, 810, 997, 999, TA1` and customers are supported (customer default `855, 856, 810`). (lib/edi/partner.ts, lib/edi/edi-server.ts)
- CLAUDE.md Phase 3a says `EDI_DOCS_OUT is now 850, 855, 856, 810, 997`. Code also has `999` and `TA1`.
- CLAUDE.md says a new partner "must carry their part number (default on)". Confirmed. It also says transport is manual in Phase 1; code now allows `sftp` and `as2` via the gateway.
- CLAUDE.md "inbound partner found from the ISA IDs" implies a full match. Code matches on IDs only and ignores qualifiers.
