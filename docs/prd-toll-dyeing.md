# PRD: Toll dyeing and processing (client-owned fabric)

Status: draft for approval. Date: 2026-12-21. Nothing here is built.
Origin: gap assessment of the live app (MSQ test org) and `db/schema.ts` against a commission dyehouse workflow.

## 1. The business we are modelling

A toll dyer never owns the cloth. The flow is:

1. A client sends fabric in **lots** (client lot no., rolls, kg, metres, greige quality).
2. The dyer builds or selects a **recipe** for the requested shade (dyes and chemicals as % of fabric weight, liquor ratio, temperature/time profile), often after a **lab dip** the client approves.
3. The lot is **split into machine loads** by each machine's kg capacity (winch, jet, jigger, stenter, etc.), and each load is processed.
4. Processed goods are **delivered back** to the client, with a delivery note showing in/out weight and any process loss.
5. The client is **invoiced for the service** (per kg or per metre), not for goods.

Money and stock consequences that the current app gets wrong for this business:

- Client fabric must **not** appear as the dyer's inventory or on the balance sheet.
- Dyes and chemicals **are** the dyer's own stock and become cost of the service.
- Revenue is a processing charge. There is no cost of goods sold on the client's fabric.

## 2. Gap summary (verified)

| Area | Today | Gap |
|---|---|---|
| Client-owned stock | `inventory_lots` has supplier and cost only. Nothing for consignment (no match for consign / owner / toll in `db/schema.ts`). Job Work is the reverse (our material at a vendor). | **Blocking.** |
| Lot detail | One quantity in base UoM, supplier batch no., dates. | Rolls, kg, metres, greige quality, shade card not recorded. |
| Recipe | `boms` / `bom_lines`: quantity per batch for one output item. | No % on weight of fabric, no per-shade versions, no lab dip. |
| Machine capacity | `work_centres`: labour and overhead rate per hour only. `resources` equipment: `daily_capacity` in slots. | **Blocking.** No kg capacity, no min load. |
| Batch splitting | `manufacturing_orders` + `mo_operations` (`work_centre_id`, `planned_hours`). | An order cannot be split into machine loads; operations are not assigned to a specific machine. |
| Processing log | MO completion runs, downtime, reject reasons. | Not per machine load. No in/out kg or process-loss tracking. |
| Delivery and billing | Shipping and Invoice-from-shipments ship and sell own stock, with COGS. | Needs delivery of client goods with no COGS and a per-kg service charge. |
| Capacity reporting | Machine utilisation report (hours run vs available, downtime). Needs a work-centre link per machine to show anything. | Cannot show kg throughput or load factor. |

## 3. Principles (from this codebase's own rules)

- **One creation path per record.** Every new document posts through the existing engines; no parallel mini-forms.
- **Client stock posts nothing to the GL.** Same pattern as stock transfers (`lib/inventory/transfers.ts`): physical movements only. The reconcile report (`inventory_vs_gl`) must exclude client-owned lots or it will fail.
- **Ownership is a property of the lot**, not a duplicate item. Lots stay the identity (unique lot code, genealogy); owner is an overlay, mirroring how `inventory_lot_locations` overlays place.
- **neon-http has no transactions.** Validate everything first, then one multi-row write; compensate loudly on partial failure.
- **Quantities are `numeric(_,6)`**, rounded with `lib/inventory/round.ts` (`roundQty`). Display through `lib/format.ts`. Dates are `YYYY-MM-DD` strings, never `new Date()`.
- **Opt-in module.** New module key `toll_processing` in `lib/modules.ts` (admin-assigned per org), with `PAGE_OWNERS` / `API_OWNERS` entries and the module-gating test satisfied. Requires `manufacturing` too (work centres and MOs).
- **Pure rules in `lib/dyeing/*` (client-safe), db halves in `*-server.ts`**, each with unit tests proven to fail on the real defect.

## 4. Phases

Each phase is shippable on its own and ends with a verified checkpoint.

### Phase 1: Client-owned stock (blocking foundation)

> **Built 2026-12-21 (dev branch only; not yet pushed or applied to production).** Built industry-neutral on the
> product owner's instruction ("this fits other users as well": co-packers, contract manufacturers, any
> manufacturer that re-lots supplier lots into internal lots), so the names below were changed in the build:
> migration is **0159** (0158 was taken); `owner_party_id` stays; `client_lot_no` became `source_lot_no`;
> `rolls`/`gross_kg`/`length_m`/`greige_quality`/`shade_ref` became `package_count`/`gross_qty`/`alt_qty` +
> `alt_uom`/`descriptor`. Opt-in module key **`customer_stock`** ("Customer-owned stock", assigned per org by an
> admin; also needs Manufacturing). **Re-lotting** was added to this phase: one lot becomes one or more new
> internal lots at the same unit cost (`lot_relots` keeps the link), for own stock and customer stock alike;
> every new lot gets an internal lot number (the dyehouse's "run lot"). Code: `lib/dyeing/ownership.ts` (pure
> rules), `lib/dyeing/owned-stock-server.ts`, `/api/customer-stock`, `/api/inventory/relot`,
> `/supply-chain/customer-stock`. Proven by `tests/client-owned-stock.test.ts`,
> `tests/customer-stock-architecture.test.ts` and `scripts/_e2e_customer_stock.ts` (25 checks on the dev
> database). **Not yet built from this phase:** roll-by-roll records (lot-level with a package count only),
> roll labels, a customer stock statement, an owner-aware issue path in any screen (the engine supports
> `forOwnerId`; nothing in the UI consumes owned stock yet: that arrives with Phase 2 and 4), undoing a re-lot,
> and re-lot from the own-stock screens (today it is reachable from the Customer-owned stock screen only).

**Data (migration 0158, additive):**
- `inventory_lots.owner_party_id uuid null` (a customer in `parties`). Null = our own stock, exactly as today.
- `inventory_lots.client_lot_no varchar(64)`, `rolls integer`, `gross_kg`, `net_kg`, `length_m numeric(20,6)`, `greige_quality varchar(128)`, `shade_ref varchar(64)`. Roll count and weights are descriptive; the lot quantity stays in the item's base unit (kg).
- Index `(org_id, owner_party_id)`.

**Rules:**
- A client-owned lot has unit cost 0 and value 0. `recalcItemCache` must exclude owned lots from `inv_value`; `on_hand_qty` splits into "own" and "client" so Stock Status can show both.
- `planIssue` (FIFO) **never** picks a client-owned lot for own production, sales or job work (same mechanism as the Quarantine exclusion). An architecture test proves it against a real violation. Only client-processing issue paths name them, and only for that owner.
- The lot code stays org-unique; the client's own number is stored beside it (as `supplier_batch_no` is today).

**Flows:**
- **Client receipt**: new document type `ClientReceipt` (`CRN-` series). Creates owned lots and placements. **Posts no journal entry.** Captures roll count, kg, metres, quality; attachments through the existing panel.
- **Client stock statement**: per client, lots on hand, received, processed, returned.
- Reconcile: `inventory_vs_gl` and `stock-vs-gl` exclude owned lots; a new check proves no owned lot has value or a journal entry.

**Done when:** receive a client lot, see it in Stock Status under the client, GL unchanged, own-stock FIFO ignores it, reconcile passes.

### Phase 2: Machine capacity and lot splitting (the core ask)

> **Built 2026-12-21 (dev branch only), first slice.** Migration is **0160**. Neutral names: capacity lives on
> `work_centres` as `max_load`/`min_load`/`load_uom`/`cycle_hours`/`parallel_units`/`kind`; a load is
> `process_batches` + `process_batch_lots` (run-lot number series `PB-`). Rules in `lib/dyeing/split.ts`, screens
> Work Centres and Machine Loads (`/supply-chain/loads`), planned from Customer-owned stock. A load only plans: it
> holds the quantity (a Done load keeps holding) and moves no stock. **Lots are merged as well as split (2026-12-21):**
> the planner combines lots three ways (even, full loads first, keep apart), and several lots can be merged into ONE
> lot at the weighted-average cost and the earliest expiry (`lib/dyeing/merge*.ts`, `/api/inventory/merge-lots`).
> **Still to build in this phase:** the date-axis
> load board with clash detection, loads linked to a Production Order in its drawer, kg throughput and load factor in
> the utilisation report, and multi-stage routing (gap #6). `recipe_snapshot` and actual in/out kg wait for Phases 3-4.

**Data (migration 0159):**
- `work_centres`: `kind` (winch, jet, jigger, stenter, dryer, other), `max_load_kg`, `min_load_kg`, `cycle_hours_default`, `parallel_units` (identical machines in one centre, default 1). Existing rows stay null = no capacity limit.
- `process_batches` (a machine load): `mo_id`, `operation_id`, `work_centre_id`, `seq`, `planned_kg`, `actual_in_kg`, `actual_out_kg`, `status` (Planned, Loaded, Running, Done, Rework, Cancelled), `planned_start`, `started_at`, `ended_at`, `recipe_snapshot jsonb`.
- `process_batch_lots`: `batch_id`, `lot_id`, `kg` (a load may mix pieces of several lots of the same shade, and a lot may feed several loads).

**Rules (pure, `lib/dyeing/split.ts`, heavily tested):**
- Given lot kg and the allowed machines with min/max, produce balanced loads: none over max, none under min unless the whole remainder is under min (flagged), fewest loads first, then even loads.
- A remainder below minimum is a warning with options (merge into the previous load if it fits max, or run a short load), never a silent drop.
- Loads must total the lot quantity to 6dp (`QTY_EPSILON`); refuse otherwise.
- Capacity is per machine, so two parallel units take two loads at once.

**UI:**
- Production Order drawer gains a **Split into loads** step: shows the suggestion, the planner edits kg and machine per load, then saves in one write.
- **Load board** (Supply Chain): machines as rows, days as columns, loads as blocks sized by cycle time; shows load factor (kg vs max) and clashes. Built from the date-axis grid in `resource-board.tsx`, not a new library.
- Equipment drawer already links to a work centre (Phase Q1); capacity fields go on the work-centre form.

**Reporting:** extend the machine utilisation report with kg throughput, average load factor and loads per day. Hours-only figures remain.

**Done when:** a 2,000 kg lot becomes four 500 kg loads on a 500 kg winch, the board shows them, and the utilisation report shows kg and load factor.

### Phase 3: Shade recipes and lab dips

**Data (migration 0160):**
- `shade_recipes`: client (party), shade name/code, fabric quality, version, status (Draft, Lab dip, Approved, Retired), liquor ratio, process profile text, created/approved by and date.
- `shade_recipe_lines`: item (dye/chemical), `pct_owf numeric(12,6)` or `g_per_l`, `stage` (dyeing, wash, finish), order.
- `lab_dips`: recipe version, sent date, client decision (approved / adjust / rejected), notes, attachment.

**Rules:**
- A line's quantity for a load = `pct_owf / 100 x load kg` (or `g/l x liquor volume`); pure function in `lib/dyeing/recipe.ts`.
- Only an **Approved** version may be used for production; using it snapshots quantities into `process_batches.recipe_snapshot`, so a later edit never re-costs a load in flight (same rule as `mo_materials` copying the BOM).
- A re-dye creates a new batch linked to the original with a reason code (shade off, uneven, other).

**Materials:** dye and chemical consumption per load comes from the snapshot, drawn from the dyer's own lots (FIFO, existing allocation and expiry rules). Reuses MO material allocation; no second consumption engine.

**Costing:** consumption plus work-centre hourly rates become the **cost of the service** (labour, overhead, dyes, utilities), posted as an MO completion is. The client fabric adds nothing to cost. Output is **not** a new inventory lot of ours; the cost closes to cost of services (new role `COGS_SERVICE`, mapped in Posting Groups, user-chosen per the Posting Groups rule).

**Done when:** an approved recipe scales to a load, the snapshot is stored, materials are allocated and consumed, and the cost of the run is visible per load.

### Phase 4: Process tracking and loss

- Complete a load with actual in/out kg, start/end time, machine, operator, re-dye flag. Builds on `completeMoRun` hour capture but per `process_batches` row.
- **Process loss and gain**: lot-level in vs out kg, with a tolerance per client and a warning (not a block) when exceeded. Shown on the delivery note.
- Downtime stays on the work centre (`production_downtime`), now shown on the load board.
- Quality hold: a load can be held before release; held goods are excluded from delivery.

### Phase 5: Delivery and processing invoice

- **Client delivery**: reuse Shipping (`sales_shipments`) with a flag for client-owned goods. Posts **no COGS and no ledger stock relief**; moves owned-lot quantity and placement only. Delivery note shows lots, rolls, in kg, out kg, loss, shade, loads.
- **Processing invoice**: item-only service lines (Service items such as "Dyeing per kg", "Finishing per metre") through the existing Invoice engine, via an `invoiceFromDeliveries` mirroring `invoiceFromShipments`, with line-level links so deleting the invoice un-invoices the delivery. Rate table per client and quality; quantity from out kg or metres as agreed.
- Re-dye loads are non-billable by default (reason-coded) and tracked as cost.
- Client stock statement and a WIP-at-processor view.

### Phase 6: Reports and portal (later)

- Throughput by machine and shade, re-dye rate by cause, on-time delivery against promised dates (reusing Delivery Performance), cost per kg, margin per client.
- Client portal view of their lots and status.

## 5. Sequencing and size

| Phase | Depends on | Rough size | Why this order |
|---|---|---|---|
| 1 Client-owned stock | none | 2 to 3 weeks | Everything else is wrong without it. |
| 2 Capacity and splitting | 1 | 3 to 4 weeks | The stated core requirement; the board is the largest UI. |
| 3 Recipes and lab dips | 1, 2 | 3 weeks | Needs loads to scale against. |
| 4 Tracking and loss | 2, 3 | 2 weeks | |
| 5 Delivery and invoice | 1, 4 | 2 to 3 weeks | Touches posting; needs careful reconcile work. |
| 6 Reports and portal | all | open | |

Phases 2 and 3 can overlap once Phase 1 lands. Estimates are rough and unvalidated.

## 6. Verification plan

- Unit tests per pure module (`split`, `recipe`, ownership exclusion, loss tolerance), each proven to fail on the defect it guards.
- Architecture tests: owned lots never picked by own-stock issue, client documents never post to the GL, no new currency or quantity formatters, no private drawers.
- E2E scripts on the dev branch (pattern of `scripts/_e2e_*`), cleaned up after.
- `npm run db:verify` after each migration; `npx tsc --noEmit` clean; the reconcile report passes on a seeded client org.
- Browser walk-through in **MSQ only** (the test org) with a seeded scenario: one client, one 2,000 kg lot, two winches, one approved recipe, four loads, one re-dye, delivery, invoice.

## 7. Risks

- **GL leakage.** The biggest risk is client stock touching inventory accounts through a path that assumes all stock is owned. Mitigation: one ownership predicate in the stock engines, an architecture guard, and the reconcile check.
- **Valuation caches.** `inv_value` and `on_hand_qty` are cached; owned lots must be excluded consistently or Stock Status will disagree with the GL.
- **Unit mix.** Fabric is sold by kg, metre or roll; conversions need the lot's own metres-per-kg, not a global factor.
- **Recipe model.** Recipes by % on weight of fabric do not fit the BOM table; forcing them in would corrupt BOM semantics. This PRD uses new tables and reuses only the allocation and snapshot patterns.
- **Scope creep** into a full textile ERP (greige purchasing, knitting, weaving). Out of scope.

## 8. Open questions for the product owner

1. Do clients ever supply **dyes** too, or is chemistry always the dyer's own stock?
2. Charged **per kg in or out**, per metre, or per load? Clients may differ.
3. Is **process loss** billed back, tolerated, or reported only?
4. Do we need **roll-level** tracking (each roll scanned in and out), or lot-level with a roll count?
5. How many machines does a typical customer run, and does any need **temperature/time curve** capture (machine integration is not planned)?
6. Is the dyehouse a separate organisation in the app, or do dyeing and own-brand production coexist in one org? This decides how strictly owned and own stock must be separated.
7. Should shade cards and recipes be reusable **across clients** for the same colour standard?

## 8a. Decisions from the product owner (2026-12-21)

Source: product owner's description of how the prospective dyehouse works. The dyehouse has **not signed up yet**, so there is no live data and no deadline from a live tenant; the design can still be validated with them before it is frozen.

| Question | Answer | Design consequence |
|---|---|---|
| 1. Who buys dyes and chemicals? | "Clients buy chemicals and dyes" (read as: the dyehouse buys its own chemistry; **to be confirmed**) | Dyes and chemicals are the dyehouse's own stock and cost of service. Ownership is a property of any lot, so a client-supplied dye would also work with no extra build. |
| 2. Charge basis | By kg, but must be flexible | Rate table has a basis per rule: kg in, kg out, metre, load. Default kg. Basis is chosen per client, overridable per rate line. |
| 3. Process loss | Reported, not billed back by default; depends on the relationship; **abnormal loss costs the dyehouse money** | Per-client loss tolerance (%). Loss within tolerance is only reported. Above it, the dyehouse records a **loss claim** (amount, reason, status) that posts as a credit to the client or a cost, never silently. See Phase 4 and 5 changes below. |
| 4. Receiving | In kg, in client lots; the dyehouse assigns its **own internal lot numbers**, depending on equipment capacity | An internal lot (run lot) is created at splitting time, one per machine load, and links back to the client lot or lots it came from. Both numbers print on every document. |
| Example | 100 kg received, 94 kg after dyeing, washing and drying | Loss = in kg minus out kg per client lot, shown as kg and %. Measured per client lot so it survives merging loads. |

### Changes to the phases because of these decisions

- **Phase 1:** lot gets `client_lot_no` (already planned). Quantity of record is kg. Metres and rolls stay descriptive.
- **Phase 2:** each saved load creates an **internal lot number** (`process_batches.run_lot_no`, org-unique, own series). `process_batch_lots` is the many-to-many map between client lots and internal lots, with kg. The split screen shows both numbers. Genealogy must answer both "which loads did client lot X go through" and "which client lots are in internal lot Y".
- **Phase 4:** loss is computed per **client lot**, not per load, by apportioning each load's out kg back to its source lots by in kg. Tolerance is a per-client setting (default blank = report only). The load board and delivery note show loss % and flag abnormal.
- **Phase 5:** delivery note shows in kg, out kg, loss kg and % per client lot. New **loss claim** record: client, lots, kg lost, abnormal kg above tolerance, agreed amount, status (Open, Agreed, Waived, Credited). An agreed claim issues a **credit note** to the client through the existing CreditNote engine (item-only line, a "Process loss claim" service item mapped to a user-chosen account), or is recorded as a cost with no credit if the client absorbs it. Invoicing basis (kg in or kg out) follows the rate rule, so a client billed on kg in is not affected by loss.
- **Gap list update:** #10 (process loss) is now fully specified above; #14 (per-client rates) gains the flexible basis.

### Still open

1. Confirm question 1 with the client (who buys dyes and chemicals).
2. Roll-level scanning in and out, or lot-level with roll count only.
3. Is the dyehouse its own organisation in the app, or does it share one with other work.
4. Are recipes reusable across clients for the same colour standard.
5. Local tax and gate-pass format, and the real stage routing (pre-treat through finishing).
6. What qualifies as "abnormal" loss: a flat % per client, or by fabric type and shade depth.

## 9. Second gap pass: what a live dyehouse hits on day one (no workarounds)

Product owner's rule for this client: **no workaround is acceptable**. Every item below is either built in the phase named, or explicitly confirmed with the client as not needed before go-live. Marked **GO-LIVE** = the dyehouse cannot run without it.

| # | Gap | Why a workaround fails | Phase | |
|---|---|---|---|---|
| 1 | Client-owned stock off the ledger | Putting client cloth in our inventory overstates assets and breaks tax and audit | 1 | **GO-LIVE** |
| 2 | Roll-level identity (roll no., kg, metres per roll) | A lot-level count cannot answer "which roll is short or damaged"; clients dispute at roll level | 1 (data), 4 (scan) | **GO-LIVE** |
| 3 | Multiple units per lot: kg, metres, rolls, with the lot's own m/kg | Billing is per kg or per metre depending on client; one global factor is wrong | 1 | **GO-LIVE** |
| 4 | Machine kg capacity, min load, parallel units | Core ask: splitting is guesswork without it | 2 | **GO-LIVE** |
| 5 | Lot split into loads, loads merged across lots of one shade | Dyehouses combine same-shade pieces to fill a machine | 2 | **GO-LIVE** |
| 6 | Multi-stage routing per order: pre-treat, dye, wash, soften, dry, stenter, compact | Each stage uses a different machine type and time; one operation per order is not enough | 2 | **GO-LIVE** |
| 7 | Shade recipes by % on weight of fabric, versions, lab dip approval | Recipes are the core know-how; BOM cannot express them | 3 | **GO-LIVE** |
| 8 | Dye and chemical weigh-out sheet per load (dispensing list, lot of each dye used) | Needed for traceability and shade repeatability | 3 | **GO-LIVE** |
| 9 | Re-dye and re-process with reason codes, and who bears the cost | Re-dyes are routine; without them cost and billing are wrong | 3, 4 | **GO-LIVE** |
| 10 | Process loss and gain per lot, client tolerance, shortage claims | Clients check in-kg vs out-kg on every delivery | 4 | **GO-LIVE** |
| 11 | Batch card / run sheet printout and roll labels with barcode | Shop floor works on paper and labels | 4 | **GO-LIVE** |
| 12 | Quality checks per load: shade (delta E), fastness, shrinkage, hand feel; pass / fail / hold | Goods cannot ship without a QC record the client can ask for | 4 | **GO-LIVE** |
| 13 | Delivery note and gate pass for client goods, packing list by roll | Legal and client paperwork; must show client lot references | 5 | **GO-LIVE** |
| 14 | Per-client rate table: per kg or per metre, by quality, by shade depth, minimum charge, surcharges | Pricing differs by client and shade; manual pricing at invoice time invites error | 5 | **GO-LIVE** |
| 15 | Processing invoice from deliveries with local sales tax and withholding rules | Invoice must tie to what was delivered, with tax correct | 5 | **GO-LIVE** |
| 16 | Cost per kg including dyes, chemicals, labour, power, steam, water, effluent | Without utility cost the margin per client is fiction | 3, 6 | Needed within first quarter |
| 17 | Client stock ageing and storage charges for goods left too long | Common commercial term; otherwise unbilled revenue | 5, 6 | Confirm with client |
| 18 | Subcontracted stages (e.g. send to an outside finisher) while keeping client ownership | Existing Job Work handles our own stock only | 4 | Confirm with client |
| 19 | Promised delivery date, priority and a due-date driven load board | Clients chase lateness; planners need to see risk | 2, 6 | **GO-LIVE** (dates), later (analytics) |
| 20 | Client-facing status (which lots are in which stage) | Reduces phone calls; not needed on day one | 6 | Later |
| 21 | Multi-currency invoices and client statements | Export clients | existing | Verify only |
| 22 | Fabric returned unprocessed or rejected at inspection | Incoming inspection finds defects; must record and notify the client | 1 | **GO-LIVE** |
| 23 | Audit trail on every owned-lot movement | Disputes about whose cloth went where | 1 | **GO-LIVE** |

Rule for the build: a **GO-LIVE** item is part of that phase's "done" definition, not a follow-up. A phase is not accepted while one of its GO-LIVE items is missing.

### Go-live scope in one line

The client can go live once Phases 1 to 5 are accepted. Phase 6 (analytics, client portal, utility costing refinements) can follow, as agreed with the client.

### Items that need the client's answer before design is frozen

Section 8 questions 1 to 7, plus: which tax and gate-pass formats apply, which stages their routing really has, and whether they use any machine interfaces.

## 10. Out of scope

Machine/PLC integration, lab spectrophotometer integration, colour-matching software, greige procurement, weaving/knitting, and a client self-service portal beyond status (Phase 6).
