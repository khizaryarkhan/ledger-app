---
id: manufacturing-and-job-work
title: Bills of material, manufacturing orders and job work
modules: [manufacturing]
code: [lib/inventory/bom-rules.ts, lib/inventory/bom-save.ts, lib/inventory/manufacturing-orders.ts, lib/inventory/mo-allocations.ts, lib/inventory/mo-completion.ts, lib/inventory/mo-costing.ts, lib/inventory/mo-rules.ts, lib/inventory/mo-batches.ts, lib/inventory/allocation.ts, lib/inventory/jobwork.ts, lib/inventory/void.ts, lib/inventory/production-performance.ts, lib/inventory/work-centres.ts, lib/inventory/genealogy.ts, lib/inventory/approvals.ts, app/api/production, app/api/inventory/boms, app/api/inventory/jobwork]
---
# Bills of material, manufacturing orders and job work

## What this is
A **bill of material (BOM)** is a recipe: ingredients and packaging in, output packs out, optional operations (time at work centres). A **manufacturing order (MO)** plans a quantity of a BOM, reserves specific lots of the ingredients, and when completed posts one journal entry that consumes those lots and creates the output lot. **Job work** sends owned material to an outside processor and receives it back transformed. Nothing posts while an MO is only planned; stock and money change only at completion (and at job-work dispatch, receipt and close).

All of this needs the Manufacturing module on the organisation.

## Vocabulary
- **BOM** (`boms`, `bom_lines`, `bom_operations`): `batch_size` is always stored in the output item's base unit; `batch_uom` remembers the unit it was typed in. `exp_yield` is the expected yield percent. Status Active, Draft or Archived.
- **Output pack**: a sales SKU (`item_skus`) of the output item; its quantity is the base content of one pack. A BOM with no output packs makes the item's base unit (stored with a null SKU).
- **Ingredient / packaging line**: packaging lines belong to one output pack (`forSkuId`).
- **Substitute**: an ordered fallback for an ingredient or packaging item.
- **Work centre** (`work_centres`): carries a labour rate and an overhead rate per hour. **Operation**: hours per batch at a work centre.
- **MO** (`manufacturing_orders`, `mo_outputs`, `mo_materials`, `mo_operations`): the order and its private copy of the recipe.
- **Allocation** (`lot_allocations`): quantity of one lot reserved to one MO for one material.
- **Completion run** (`production_runs`, `production_consumptions`, `production_outputs`): one posting of good output, rejects and consumption. Numbered in the `BUILD-` series (the entry's document number).
- **Job work order** (`job_work_orders`, `job_work_receipts`): statuses Dispatched, PartiallyReceived, Closed.

## How it works

### BOM rules (builder and save)
- One output pack, one ingredient and one packaging line per pack is listed once; duplicates are refused and also blocked by unique indexes.
- Needs a name, a batch size above zero, at least one ingredient with an amount above zero; outputs and packaging amounts above zero; expected yield between 0 and 100 (exclusive of 0); operations need hours above zero.
- A packaging line must point at an output pack of this BOM (or the base unit when there are none).
- **Batch unit**: the batch may be typed in any unit of the same dimension as the output item's base unit (a weight item takes a weight unit). A unit of another dimension is refused. The server stores the converted base size.
- **Substitutes**: ingredient substitutes need an amount (in the substitute's own base unit), cannot be the ingredient itself, cannot repeat, and the substituting item cannot also be an ingredient or packaging in the same BOM. Packaging substitutes store a **ratio per one unit of the main packaging item** and must be identical on every pack line that uses that packaging item; an item that is both ingredient and packaging cannot have packaging substitutes.
- **SKU limits**: an ingredient or substitute may be limited to certain supplier SKUs. Not allowed for items whose sourcing is open.
- Saves are atomic by validation then one multi-row insert per table; a failed create deletes the header, a failed edit restores old lines. An edit carries `updatedAt` and a stale one is refused with 409 ("someone else changed this BOM").
- "New BOM" for a product copies its latest Active BOM under a new code `<source>-V2`.
- Outputs on one BOM must all be packs of the **same item**. Co-products of a different item are not supported by completion.
- Only company_admin / super_admin may create or edit BOMs and work centres (`app/api/inventory/boms/*`, `app/api/production/work-centres`).
- Advisory only (never blocks): a quantity four times off from a reference batch is flagged; a weight balance check compares kg in with kg out for weight items.

### MO lifecycle
Statuses and allowed moves (lib/inventory/manufacturing-orders.ts):

| From | May go to |
|---|---|
| Draft | Scheduled, Cancelled |
| Scheduled | Released, Draft, Cancelled |
| Released | InProgress, Scheduled, Cancelled |
| InProgress | Completed (only through completion), Released, Cancelled |
| Completed | none |
| Cancelled | Draft |

- Creating an MO: choose the output item and at least one output pack with quantity. It starts Draft (or Scheduled if asked). It copies the BOM's materials, substitutes, SKU limits, operations (with the work centres' rates at that moment), each pack's base content and the yield. A later BOM edit never changes an order already planned.
- Scheduled and Released orders post nothing; their remaining output counts as **expected stock** in Stock Status. InProgress orders also count.
- Changing what the order makes or its BOM is refused once lots are allocated, once completion runs exist, or while a completion awaits approval.
- Starting an order (InProgress) stamps `started_at` again each time it moves Released to InProgress.
- Moving InProgress back to Released is refused while lots are allocated. Cancelling releases every allocation (nothing was ever posted) and is allowed even with posted partial runs, which stay posted. Re-opening (Cancelled to Draft) is refused when posted runs exist.
- "Completed" cannot be set by status change; it is set by the final completion run.
- Delete is refused for a Completed order or one with a production run.

### Allocation (choosing lots)
- Allowed only while the order is InProgress. Nothing is pre-selected. A "suggestion" is the earliest-expiry-first split (lots with expiry first, then no-expiry by oldest receipt) and is applied only by an explicit action.
- Allocation is by quantity, so one lot can be split across orders. Over-allocating a lot beyond its remaining quantity is refused, re-checked after the write (a race gives "another order just reserved this lot"). Quarantine stock is excluded.
- An **expired lot** (expiry strictly before today) can be allocated only with a reason, which is kept on the allocation and audited when consumed.
- A material is made from one source: its main item or exactly one substitute, never a mix, in allocation and again at completion.
- Under a supplier-SKU limit a lot whose supplier SKU is unknown (receipts without a PO, counts, opening stock, production) is refused, as is a lot of another SKU.
- A **substitute is only proposed**, never applied: the first substitute (in BOM order) able to cover its own full amount is suggested when the main item cannot cover; a planner accepts it by allocating its lots.
- While a completion is waiting for approval, allocations, status changes and plan edits are locked.

### Completion
`completeMoRun` posts one entry per run (series Production, source type Production) after the claim and checks below:

```
Cr each consumed component's stock account (exact lots, at lot cost)
Dr work in progress (materials)
Dr work in progress / Cr labour absorbed, Cr overhead absorbed   (hours x work-centre rates)
Dr output item's stock account / Cr work in progress             (good output)
Dr scrap & yield loss / Cr work in progress                      (loss beyond expected yield)
```
Work in progress nets to zero on every run. The order accounts (WIP open orders, labour, overhead, scrap loss) come from the **output item's** posting group, falling back to the default Finished Goods group when that group's type lacks the role.

- Consumption comes only from this order's allocations, never FIFO and never a typed cost. Defaults: a final run consumes everything allocated; a partial run consumes its share of what is left to make, except packaging, which follows the pack it belongs to.
- A run is partial if some output packs remain; the order stays InProgress with allocations reduced. A **final** run (every pack done, or flagged final) completes the order and releases whatever is still allocated, with no entry (it never left).
- Default hours per operation are the planned hours in proportion to what the run made. Entered hours are stored per run along with whether each was typed or defaulted.
- **Yield**: with expected yield y, a run of G good and R rejected base units may lose (G+R)x(1-y) normally. That normal loss is absorbed into good output cost. Rejects above it are abnormal and written off to scrap loss at the same unit cost as good output. No yield on the BOM means 100%, so every reject is abnormal. Packaging is outside yield: it follows its own pack. Packaging consumed for a pack that produced nothing good goes to scrap.
- Cost per output pack: shared cost (ingredients, labour, overhead) split by each pack's share of good base quantity, plus that pack's own packaging. Rounding lands on the largest pack so outputs plus scrap equal what went in.
- **Refused**: order not InProgress; an output pack with no base content; nothing produced; consuming a lot not allocated to this order or more than allocated; a mixed material source; a non-stocked substitute; an allocated lot that no longer holds the quantity (issued elsewhere, or in Quarantine); nothing with a cost consumed; a completion date before the received date of a consumed lot; an expired lot consumed without a reason; any rejected quantity without a scrap reason code.
- **Concurrency**: a run first claims the order (`completing_at`, stale after 5 minutes). If a stock write fails after the entry posted, it reverses movements, deletes the run and entry, and restores allocations and counters.
- **Approval**: if the organisation set a "production_build" threshold (or always-require) and the run's total cost reaches it, the run is not posted; it is staged for a different user's approval (`pending_approvals`, type `mo_completion`) with the resolved consumption and date, and the order is locked until approved or rejected. Approving re-runs completion with the stored input.
- Voiding a run (`DELETE /api/inventory/production/[id]`): restores consumed lots (not re-allocated), removes the output lot, deletes the entry and run, takes the packs back off the order, and reopens a Completed order as InProgress. Refused when the produced stock has already been used, when the order is mid-completion, or when the books are closed through that date. Voiding a final run of an order is how to correct it.

### Packs, batches and MO quantities
SKU quantities are the truth and "number of batches" is derived (fractions allowed). Typing batches scales pack quantities in proportion. Part batches and nothing allocated only warn.

### Job work
Send owned material to a vendor, get it back transformed:
```
Dispatch:  Dr work in progress - open orders   Cr stock account of the sent item   (at FIFO lot cost)
Receipt:   Dr stock account of received item
             Cr work in progress - open orders (that tranche's slice of carried material cost)
             Cr GR/IR clearing (the processing fee, not yet billed)
Close:     lost material:  Dr scrap & yield loss   Cr work in progress - open orders
           yield gain:     Dr work in progress - open orders   Cr production variance
```
- Dispatch, receipt and close all use the **sent item's** WIP open-orders account so the order nets to zero. The received lot cost is carried material cost plus processing fee; every tranche uses the same per-unit dispatch rate.
- Each receipt also writes an ordinary goods receipt for the fee only, so the normal bill-from-receipt flow bills the job worker for the fee. Material is never billed (it was already owned).
- Wastage is never assumed; it is recognised only when the order is closed, as the gap between sent and received (measured in the sent item's units, using `materialQtyConsumed` when units differ). Material lost needs a scrap reason code; receiving more than sent needs explicit confirmation.
- Dispatch needs a job worker (supplier or label), a quantity above zero, a tracked item, and stock with a cost; it is refused if the item has no cost on hand or if stock at the chosen location is insufficient. Dispatch from Quarantine is refused. Dispatch is staged for a second user's approval when the organisation's `jobwork_dispatch` threshold is reached or set to always-require, and by default (when no threshold row exists at all) it is always staged. If an admin saved a threshold row with no limit and always-require off, dispatch posts directly. A staged dispatch returns `pending: true` and posts nothing.
- Receiving on a Closed order is refused (reopen first). Reopening moves it back to Dispatched or PartiallyReceived.
- Void (`DELETE /api/inventory/jobwork/[id]`) unwinds newest-first (close entry, receipts, dispatch) and is refused if a fee bill exists or received stock was used downstream.

### Production data points and reports
- **Planned vs actual**: MO planned `scheduled_date` to `due_date`, actual `started_at` to `completed_at`; job work `dispatch_date` to `expected_return_date`. The **first due date is kept** (`original_due_date`, reschedule count); the report shows on time against the original and the current.
- **Reasons are fixed codes**, never free text. Delay: material_shortage, supplier_late, machine_breakdown, labour_shortage, quality_hold, capacity, customer_change, planning, other. Downtime (planned flag in brackets): breakdown, no_material, no_operator, quality, power, changeover (planned), maintenance (planned), other. Scrap: material_defect, machine_fault, operator_error, setup, process, contamination, damage, other.
- Report screens: Production performance (`/accounting/reports/production-performance`, `GET /api/production/performance`), Subcontractor yield (`/accounting/reports/jobwork-yield`), Lot traceability (`/accounting/reports/lot-traceability`, `/api/inventory/lots/[id]/genealogy`), MO report PDF (`GET /api/production/mos/[id]/report`), Delivery risk (watchdog alerts for late MOs and jobs).
- Downtime is its own record (`production_downtime`): a work centre and/or an MO, start and end instants, a reason. A planned window still in the future counts as booked, not downtime. It records time only and posts nothing.
- Lot genealogy walks purchases back through production runs and job work, and forward to sales or remaining stock, depth-limited to 15 hops. A multi-pack run charges each output lot only its share of the run's consumption.

## Rules the system enforces
- An MO posts nothing until a completion run; completion consumes exactly the allocated lots at their own cost. (lib/inventory/mo-completion.ts)
- Allocation only while InProgress; an expired lot needs a reason; one source per material; unknown-SKU lots refused under a SKU limit. (lib/inventory/mo-allocations.ts, lib/inventory/allocation.ts)
- A substitute is proposed and accepted only by allocating its lots. (lib/inventory/allocation.ts `proposeSubstitute`)
- A BOM lists each pack, ingredient and packaging line once; outputs must be packs of one item. (lib/inventory/bom-rules.ts, db unique indexes)
- Stale BOM edits are refused with 409. (lib/inventory/bom-save.ts)
- Status moves follow the table above; Completed only via completion. (lib/inventory/manufacturing-orders.ts `TRANSITIONS`)
- A final run releases leftover allocations; a cancelled order releases all. (lib/inventory/mo-completion.ts, lib/inventory/manufacturing-orders.ts)
- Rejected quantity needs a scrap reason; lost job-work material needs a scrap reason; a gain needs confirmation. (lib/inventory/mo-completion.ts, lib/inventory/jobwork.ts)
- Only abnormal loss beyond expected yield is written off; normal loss stays in good output cost. (lib/inventory/mo-costing.ts)
- A completion above the approval threshold is staged for another user, and the order is locked meanwhile. (lib/inventory/approvals.ts, lib/inventory/mo-completion.ts)
- A completion is claimed per order so two cannot post at once; failures after posting compensate. (lib/inventory/mo-completion.ts)
- Voiding refuses when the produced stock was used. (lib/inventory/void.ts, lib/inventory/valuation.ts)
- Recording production, job work and downtime needs company_user or above; BOMs, work centres need an admin. (lib/api.ts `canPostInventoryTxn`, app/api/production, app/api/inventory/boms)
- Job-work orders use the sent item's work-in-progress account for dispatch, receipt and close. (lib/inventory/jobwork.ts)

## What it reads and writes
`boms`, `bom_lines`, `bom_operations`, `bom_line_substitutes`, `bom_line_allowed_skus`, `work_centres`, `manufacturing_orders`, `mo_outputs`, `mo_materials`, `mo_operations`, `mo_material_substitutes`, `mo_material_allowed_skus`, `lot_allocations`, `production_runs`, `production_consumptions`, `production_outputs`, `production_downtime`, `job_work_orders`, `job_work_receipts`, `goods_receipts`, `goods_receipt_lines`, `pending_approvals`, `approval_thresholds`, `inventory_lots`, `inventory_movements`, `journal_entries`, `journal_lines`, `supply_chain_alerts`.

## Screens and routes
Pages: `/supply-chain` (the MO board, schedule and orders together), `/supply-chain/bom`, `/supply-chain/work-centres`, `/accounting/jobwork`, `/accounting/reports/production-performance`, `/accounting/reports/jobwork-yield`, `/accounting/reports/lot-traceability`, `/accounting/reports/delivery-risk`.
Routes: `/api/inventory/boms`, `/boms/full`, `/boms/[id]/full`, `/boms/suggest`, `/api/production/mos`, `/mos/[id]`, `/mos/[id]/allocations`, `/mos/[id]/complete` (`?preview=1` returns the costing without posting), `/mos/[id]/report`, `/api/production/work-centres`, `/downtime`, `/performance`, `/api/inventory/production/[id]` (void a run), `/api/inventory/jobwork` and its `[id]`, `receive`, `close`, `reopen`.

## Ask the user when…
- Which BOM version to plan when a product has several Active BOMs; which output packs and how many.
- A material is short: ask whether to use a proposed substitute, wait, or reduce the order. Never choose a substitute silently.
- Which lots to allocate when the earliest-expiry suggestion is not what the user wants, or when a lot is expired (and why it is acceptable).
- How many good packs, how much was rejected and why, and the hours worked if they differ from plan, before completing.
- Whether a shortfall in output means the order is finished (final run) or more will follow (partial run).
- For job work: how many units came back, in which unit, what processing fee, and whether the order is finished (close) or more is expected.
- Which entity is the job worker, and whether material left under another supplier's document.

## Never do / the system refuses
- Never post production by hand with journal entries to stock or work-in-progress accounts; use an MO or job work.
- Never consume stock that is not allocated to the order, and never complete an order not InProgress.
- Never mix a material's main item with a substitute.
- Never change a BOM's structure on an order already allocated; schedule a new order for what is left.
- Never void a completion whose output has been sold or used.
- Never reopen a Cancelled order that has posted runs.
- Never assume a unit conversion between weight, volume and count.

## Known gaps, not built
- No stock-reservation of lots at Scheduled/Released; lots are chosen only once InProgress.
- No co-products or rework outputs of a different item.
- Packaging substitutes have no supplier-SKU limits.
- The completion compensation path and the approval-claim path have no automated test (they need a database).
- `started_at` is overwritten on every Released to InProgress move. The API default completion date is the server's UTC date (screens send the local date).

## Discrepancies
- The comment in lib/inventory/bom-rules.ts says substitutes are "saved with the recipe; orders do not read it yet". Manufacturing orders do read them (copy to the MO, proposal, allocation, completion costing). Code wins.
- The header comment in lib/inventory/jobwork.ts describes dispatch to a "Materials with Job Worker" account and wastage to Inventory Adjustments. The code uses the WIP open-orders role for the clearing account, scrap loss for lost material and production variance for a gain. Code wins.
- CLAUDE.md says "Build" (an ad-hoc production run) was removed. Confirmed: only MOs produce stock. The `BUILD-` prefix survives as the run number label; `production_runs` rows from before orders (no `moId`) can still exist and be voided.
