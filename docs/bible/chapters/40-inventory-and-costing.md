---
id: inventory-and-costing
title: Inventory, lots and costing
modules: [manufacturing, accounting]
code: [lib/inventory/item-kinds.ts, lib/inventory/valuation.ts, lib/inventory/locations.ts, lib/inventory/transfers.ts, lib/inventory/adjustments.ts, lib/inventory/adjustment-rules.ts, lib/inventory/item-ledger.ts, lib/inventory/round.ts, lib/inventory/uom.ts, lib/inventory/void.ts, lib/inventory/references.ts, lib/inventory/reorder.ts, lib/accounting/documents.ts, app/api/inventory]
---
# Inventory, lots and costing

## What this is
The app keeps a perpetual stock ledger. Every unit of a stocked item sits in a **lot**, which is a dated cost layer (a quantity bought or made at one unit cost). Stock leaves oldest lot first (FIFO) at that lot's own cost, and every movement is logged so the value of stock can be proven against the general ledger. The accounts stock posts to are never typed on a line: they come from the item's posting group (chapter 42).

Receiving and shipping documents (goods receipts, shipments, invoicing from them) are described in another chapter. This chapter covers the stock engine they all call.

## Vocabulary
- **Item** (`ap_items`): a product or service. Its **kind** (`productType`) decides accounting behaviour.
- **Tracked item**: a kind that holds stock (FinishedProduct, StockItem, RawMaterial, WorkInProgress). Untracked kinds (NonInventory, Service, OtherCharge) never create lots.
- **Lot** (`inventory_lots`): one cost layer. `orig_qty`, `remaining_qty`, `unit_cost` (home currency per base unit), `received_date`, optional `expiry_date`, `supplier_batch_no`, `status` Open or Depleted.
- **Movement** (`inventory_movements`): one row per lot pick or lot creation. Types seen: `receipt`, `produce`, `jobwork_receipt`, `issue_sale`, `issue_production`, `issue_jobwork`, `return_sale`, `return_purchase`, `adjustment`, `revalue`, `transfer`.
- **Base unit** (`baseUom`): every stock quantity is stored in the item's base unit. Cartons, cases and so on are only entry units that are converted to base.
- **Placement** (`inventory_lot_locations`): which stock location holds how much of a lot.
- **Location** (`stock_locations`): a place stock sits. Types: Store, WIP, FinishedGoods, Transit, Quarantine.
- **Allocation** (`lot_allocations`): quantity of a lot reserved for a manufacturing order (chapter 41).
- **Posting group**: maps the item to its stock, sales and cost-of-sales accounts (chapter 42).

## How it works

### Item kinds
| Kind | Code | Tracked | Sellable | Buyable | Producible | Consumable |
|---|---|---|---|---|---|---|
| FinishedProduct | FP | yes | yes | yes | yes | yes |
| StockItem (trading goods) | SI | yes | yes | yes | no | yes |
| RawMaterial | RM | yes | no | yes | no | yes |
| WorkInProgress | WIP | yes | no | no | yes | yes |
| NonInventory | NI | no | yes | yes | no | no |
| Service | SV | no | yes | yes | no | no |
| OtherCharge | OC | no | yes | yes | no | no |

(lib/inventory/item-kinds.ts). The columns are the kind's flags. An item can override sellable/buyable with its own `canBeSold` / `canBePurchased` switches; a null switch means "use the kind's flag". New items get defaults: raw material bought not sold, WIP neither, finished product sold not bought, everything else both.

An unrecognised or missing `productType` is read as FinishedProduct (`kindOf`).

### Creating an item
`POST /api/inventory/items`: name must be unique in the org ignoring case and spaces; base unit must be a known unit; accounts are checked by `prepareItemAccounting` (below). The stored `itemType` field (Service / Non-Inventory / Inventory) is only a legacy label derived from the kind.

For a tracked item the three account fields (`assetAccountId`, `cogsAccountId`, `incomeAccountId`) are optional overrides; normally they stay empty and the posting group supplies them. For an untracked item, `incomeAccountId` is required when it can be sold and `expenseAccountId` when it can be purchased, and each is type-checked.

### Lots and receipts
A receipt creates a lot, a placement at the receiving location and a `receipt` (or `produce` / `jobwork_receipt`) movement, then refreshes the item's cached on-hand quantity and value from its Open lots (`recalcItemCache`, which is authoritative).

Lot numbers: for FinishedProduct and WorkInProgress the system always generates the lot number. For StockItem and RawMaterial the caller's number is used as given (the screens pre-fill a suggestion). Lot numbers are unique across the organisation. The supplier's own printed batch goes in `supplier_batch_no`, never in `lot_no`.

### Issuing stock (FIFO)
`planIssue` (read-only) then `commitIssue` writes. Rules of the plan:
- Lots are taken oldest `received_date` first, then oldest created. Location only narrows what is reachable inside a lot; it never reorders layers.
- Quantity allocated to manufacturing orders is on hand but not issuable by anyone else.
- Stock in a Quarantine location is skipped by FIFO.
- A shortage is refused. Nothing is ever issued without a lot behind it and nothing is costed at a typed price.
- Specific lots can be forced (`restrictLotIds`, used for supplier returns), or exact lot quantities (`exactPicks`, used when a manufacturing order completes).
- Stock on a lot with no placement row is drawn anyway and counted as `unlocatedQty`; reconciliation reports it. It is not refused.

### Locations and transfers
- Locations are created on demand; an org that holds stock gets a default "MAIN" store. The default location is the one flagged `is_default`.
- A location id from a request is always resolved through `resolveLocationId`, which checks it belongs to this org and is active. Naming a Quarantine location as the source of an issue is refused. Receiving into Quarantine is allowed.
- A **transfer** (`postStockTransfer`, series `STF-`) changes where a lot sits, never its cost or quantity. It posts a journal entry only when the two locations map to different inventory accounts; otherwise nothing is posted. Transferring out of Quarantine is the release step and is allowed. An untracked item cannot be transferred. Source and destination must differ.

### Sales, purchases and returns through ordinary documents
Posting an Invoice, SalesReceipt, Bill, Expense, CreditNote, RefundReceipt or VendorCredit with a tracked item also moves stock (`planDocumentInventory` in lib/accounting/documents.ts):
- **Sale (Invoice, SalesReceipt)**: issue from lots FIFO; post Dr cost of sales, Cr stock at lot cost, beside the revenue lines. An item with "can be sold" off is refused.
- **Purchase (Bill, Expense)**: the line's debit goes to the item's stock account and a new lot is created at line amount converted to home currency divided by base quantity. A line quantity entered in a pack unit is converted to base first.
- **Goods returned switch** (`goodsReturned`) on CreditNote, RefundReceipt and VendorCredit: unticked means a price credit and no stock moves; a vendor credit on a stocked item then goes to purchase price variance, not stock.
- **Customer return**: goes back into the lots that were sold to that customer (invoices and shipments, most recent first, net of earlier returns) at each lot's current cost, reversing cost of sale. Returning more than was sold to that customer through lots is refused. The customer must be picked from the list.
- **Supplier return**: leaves the lots that supplier supplied, at lot cost; any difference between the credit amount and lot cost goes to purchase price variance.
- A line flagged `costedAtShipment` (invoices made from shipments) moves no stock and books no cost of sales, because both happened at shipment.
- Invoice price differing from receipt price on a bill-from-receipt: the difference goes to purchase price variance and the share still in the lot moves into the lot's cost (`revalueLot`). The lot cost can never go below zero.

### Stock counts, opening stock and write-downs
- **Count** (`postStockCount`, series ADJ-, source type StockCount): sets lots to the counted quantity. A shortfall is issued from that lot at its cost; a surplus is added back to that lot at its cost; both post against the Inventory adjustments role. Stock found with no lot becomes a new lot at a unit cost the counter states. A count may not take a lot below what manufacturing orders have allocated from it. Every counted lot already matching is refused as "nothing to adjust".
- **Opening stock**: a count with the opening flag. New lots only (no existing lots counted), unit cost above zero, credited to Opening Balance Equity instead of Inventory adjustments, so it does not distort the first period margin. Still source type StockCount.
- **Write-down** (`writeDownLot`, source type WriteDown): lowers one lot's unit cost, reason one of NRV, Expiry, Damage, Recall, Other; posts Dr Inventory write-downs, Cr stock account. A write-up is refused ("cost is not raised by opinion"). Posts a zero-quantity `revalue` movement.
- Both are voidable (`voidStockAdjustment`); the stock side is undone exactly.
- These screens and routes need the Manufacturing module on the organisation, even though they post accounting entries.

### Voiding and deleting
- Voiding a stock-moving document reverses its movements (`reverseInventoryByEntry`). It refuses if a lot it created has been partly consumed since: delete the later document first.
- Voiding a goods receipt is refused while a bill exists against it; voiding a shipment while an invoice exists; both say "delete the bill/invoice first".
- An item cannot be deleted while lots, order lines, receipts, shipments, BOM lines or outputs, production runs or expected deliveries reference it (`itemReferences`); the route answers with the list.
- An item with stock movements has its base unit and kind locked.

### Number precision
Quantities are `numeric(_,6)` (6 decimals). Unit cost and rates are 6 decimals. Money amounts on movements are 4 decimals; the general ledger is 2. `roundQty` is for quantities, `round4` for money at 4 decimals, `round6` for unit costs. `QTY_EPSILON` (0.000001) is the only "is this remainder zero?" threshold: anything the column cannot tell from zero is zero. Display shows quantities up to 5 decimals and money at least 2 (display rules live in lib/format.ts).

### Units of measure
`lib/inventory/uom.ts` holds known units in four dimensions (mass, volume, count, length). Conversion within a dimension is automatic. Across dimensions there is no universal factor (kg to pieces is impossible without a stated factor) and the app refuses rather than guesses.

### Reading stock back
- **Item Ledger** (`/accounting/reports/item-ledger`, `GET /api/inventory/item-ledger`): per item, opening, each movement with running balance, closing. Reads `inventory_movements`; transfers are excluded. A movement carrying value but no journal entry is flagged "No ledger entry". Capped at 5,000 movements, and says so.
- **Stock vs GL** (`/accounting/reports/stock-vs-gl`, `GET /api/accounting/stock-vs-gl`): per inventory account, stock value from movements vs the ledger balance. A gap under 1.5 cents is treated as rounding. Also compares open job-work value to the work-in-progress account. Reconcile checks `inventory_vs_gl`, `lot_placement_balances` and `placement_tenancy` do the same in code.
- **Reorder suggestions** (`/supply-chain/reorder`): shortfall = minimum on hand minus (on hand + expected − committed); suggested quantity covers the shortfall and is never below the preferred supplier's minimum order quantity.
- Other reads: `GET /api/inventory/lots`, `/reports` (stock status and valuation), `/dashboard`, `/alerts`.

## Rules the system enforces
- A shortage on any issue is refused with the available, allocated and requested quantities; nothing is posted. (lib/inventory/valuation.ts `planIssue`, `refuseShortfall`)
- FIFO decides by lot, oldest received date first; location never reorders cost layers. (lib/inventory/valuation.ts)
- Stock allocated to another manufacturing order is not issuable by sales, shipments, builds, job work or transfers' FIFO picks. (lib/inventory/valuation.ts `allocatedByLot`)
- Quarantine stock is never picked by FIFO and cannot be named as an issue source; transfers out of it are allowed. (lib/inventory/locations.ts `NON_ISSUABLE_TYPES`, `resolveLocationId`)
- Every location id is resolved against the organisation before use. (lib/inventory/locations.ts `resolveLocationId`)
- A tracked item whose posting group has an unmapped required role cannot move stock at all; loading the item refuses with a message pointing to Posting Groups. (lib/inventory/valuation.ts `loadItemCostInfo`)
- A transfer moves placement only, never cost; it posts only across different inventory accounts. (lib/inventory/transfers.ts)
- A write-down can only lower unit cost, and the lot must hold stock. (lib/inventory/adjustments.ts)
- A count cannot go below the quantity allocated to manufacturing orders. (lib/inventory/adjustments.ts)
- Opening stock is new lots only and needs a cost above zero. (lib/inventory/adjustment-rules.ts)
- A customer return can only go back into lots sold to that customer, up to what was sold net of returns. (lib/inventory/valuation.ts `planCustomerReturn`)
- Voiding refuses when stock a document created has been consumed downstream. (lib/inventory/valuation.ts `reverseInventoryByEntry`, lib/inventory/void.ts)
- An item name is unique per organisation ignoring case and surrounding spaces. (lib/inventory/item-name.ts)
- An item with stock history cannot change base unit or kind; a tracked item that holds stock cannot have its inventory account changed on the item, only by remapping its posting group, which posts a reclass. (app/api/inventory/items/[id]/route.ts)
- A Service, NonInventory or OtherCharge item that can be sold must have an income account, and one that can be purchased an expense account, each of an allowed type. (lib/accounting/account-roles-server.ts `prepareItemAccounting`)
- Item create is open to any org user (so a quick-add on an invoice works); edit and delete need company_admin or super_admin. (app/api/inventory/items/route.ts, app/api/inventory/items/[id]/route.ts)
- Recording stock transactions (counts, transfers, jobs, MOs) needs role company_user or above; reps and platform admins are excluded. (lib/api.ts `canPostInventoryTxn`)
- SKUs, supplier links and BOM structure are admin-only writes. (app/api/inventory/skus/route.ts, supplier-skus/route.ts, boms/route.ts)
- Inventory routes except items, SKUs, supplier-SKUs belong to the Manufacturing module; an org without it gets 403. (lib/modules.ts, app/api/inventory)
- Selling is refused for an item whose "can be sold" is off; credit notes and returns are exempt. (lib/accounting/documents.ts)
- Goods a customer owns (module "Customer-owned stock") are held as lots with an owner. They cost nothing, post no journal entry, are left out of the item's on-hand quantity and value, and are never drawn by our own sales, shipments, builds, job work, allocations, counts or write-downs. (lib/dyeing/ownership.ts `lotsForIssue`, lib/inventory/valuation.ts `planIssue`)
- A receipt of customer goods needs the customer, a date, and per lot the item, a quantity and the customer's own lot number; the same customer lot twice for one item is refused, and so is a customer delivery reference already received. (lib/dyeing/ownership.ts `clientReceiptError`, lib/dyeing/owned-stock-server.ts)
- A receipt of customer goods can be voided only while every lot is untouched: nothing issued, converted or allocated. (lib/dyeing/owned-stock-server.ts `voidClientReceipt`)
- Re-lotting turns one lot into one or more new internal lots, for our own stock or a customer's. It moves quantity at the same unit cost, so value and the books do not change; the new lots keep the original's age, owner and dates, and the link back is kept. Allocated stock cannot be moved. (lib/dyeing/ownership.ts `relotError`, lib/dyeing/owned-stock-server.ts `relotLot`)

## What it reads and writes
- Terminology: in the processing screens a **batch** (also called a machine batch; numbered PB-) is one run of a quantity of goods on one machine. It is not a supplier's batch number on a received lot, nor the batch size of a bill of materials, and it is not a lot (a lot is stock on hand). Before 2026-12-21 the screens called a machine batch a "load"; the web addresses (`/supply-chain/loads`, `/supply-chain/load-reports`) and the code names are unchanged.
- A machine (work centre) may carry a largest and a smallest batch, a unit, hours per batch and a count of identical machines. A lot bigger than the largest batch is split into machine batches: the fewest batches, then as even as possible, never over the largest and flagged when under the smallest. A batch may take pieces of several lots of one owner, and a lot may feed several batches; each batch gets an internal run-lot number (PB-). Batches only plan a quantity: no stock moves and nothing posts. A planned, running or finished batch holds its quantity, so another batch or a re-lot cannot take it; cancelling a batch frees it. (lib/dyeing/split.ts, lib/dyeing/batches-server.ts)
- When several lots are planned together there are three ways to combine them: even batches (the lots are combined, then split into the fewest evenly sized batches, so small lots fill a machine), full batches first (fill the machine to its largest batch, then one remainder), and keep each lot apart (each lot runs on its own batches and never shares one, to keep a shade or batch distinct). (lib/dyeing/split.ts `planByMode`)
- Merging turns several lots of one item and one owner into ONE new lot, the mirror of re-lotting. The new lot costs the weighted average of the quantity taken, expires on the earliest expiry of the lots, and keeps the age of the oldest, so a merge never makes stock look fresher. Our own stock and a customer's, or two customers', are never merged. A supplier, batch or descriptor is kept only when every lot agrees; the link back to every original is kept. Quantity held by orders or machine batches cannot be merged. Value does not change and nothing posts. From Customer-owned stock (tick lots, Merge into one lot) or Stock Valuation, detail by lot, for our own stock. (lib/dyeing/merge.ts, lib/dyeing/merge-server.ts)

- A formula is the ingredient list for treating one batch (a dye recipe, a coating mix, a seasoning blend, a plating bath). Each ingredient is given as a % of the batch's weight or an amount per litre of the medium it is dissolved in (the formula's medium ratio is the litres per batch unit), grouped in named steps. Formulas are versioned under one code, optionally for one customer, and move Draft, Trial, Approved, Retired. A trial is a small sample the customer approves; if a formula has trials its latest must be approved before the formula can be, and an approved formula is never edited (make a new version). Only an approved formula can be put on a planned batch: the ingredient quantities are worked out for that batch's size, converted into each item's own stock unit, and frozen on the batch, so a later change never alters a batch in progress. The weigh-out sheet (printable from Machine batches) lists the frozen quantities step by step with the earliest-expiry lots of free own stock to take from; it reserves and consumes nothing. Formulas live under Supply Chain, Formulas (`/supply-chain/formulas`). (lib/formulas/formula.ts, lib/formulas/formula-server.ts)

- Finishing a batch records what actually went in and came out, the operator and a note (Machine batches, Finish). The batch must be Running; a bare status change to Done is refused. Process loss is reported per source lot, not per batch: each batch's in and out are shared back to its lots in proportion to how much of each it took, so it survives splitting, merging and running a lot in several batches. A re-run's own loss adds to the lot's loss, but the quantity it puts in again is not counted as new material. A tolerance (a % of the quantity put in) can be set per customer, with an organisation default (Loss tolerance on Machine batches, admins); a loss above it is flagged as abnormal with the quantity over, never refused, and with no tolerance a loss is only reported. Loss by lot is a view on Machine batches.
- Checks are recorded against a batch as Pass, Fail or Hold, each named by the organisation (suggestions: appearance, strength, dimensions, shrinkage, hand feel, moisture, weight). The batch's quality is derived from them, never stored: the latest result of each check name counts, any Hold holds the batch, otherwise any Fail fails it, otherwise all Pass passes it. A fail is cleared by recording a new Pass for the same check. A held or failed batch's goods are left out of delivery (delivery itself is a later phase).
- A re-run is a new planned batch linked to a finished one with a reason (result off target, uneven, damaged, other). It takes up to what came out of that batch, less what earlier re-runs already cover, from the same lots in the same proportions. It does not hold the source lots a second time (the original already does), so it is never refused for quantity the goods already account for. The batches list also shows the stoppage minutes of the machine that overlapped each batch. (lib/dyeing/loss.ts, lib/dyeing/tracking-server.ts)

- Customer deliveries hand finished goods back to the customer who owns them (Supply Chain, Customer Deliveries, `/supply-chain/customer-deliveries`; module Customer-owned stock). Quantity and lot number only: a delivery posts no journal entry, no cost and no stock value, never touches your own stock, and is separate from Shipping. Goods are offered once the batch they were in is finished, split over the customer's lots; a batch on hold or that failed a check is listed but cannot go, and goods sent for a re-run are not deliverable from the original batch. Delivering frees quantity on the customer's lot: what went out plus the lot's share of the process loss, so a lot handed back in full is emptied exactly, and the quantity machine batches held on the lot shrinks by the same amount so nothing stays wrongly blocked. A delivery note prints the customer's lot beside ours, the batch, what went out, the loss and the checks. A delivery can be voided, which puts the quantity and placements back, until it has been invoiced. (lib/dyeing/delivery.ts, lib/dyeing/delivery-server.ts)

- Service rates and the service invoice bill the work done on a customer's goods, never the goods (Customer deliveries, Service rates and Invoice the work done). A rate rule names a service to bill (a service or other non-stock item with an income account, never a stocked item, so invoicing can never move stock), a rate per unit charged on the quantity delivered or the quantity received, and an optional minimum charge. A rule may be for one customer and/or one kind of goods; the most specific wins: this customer and these goods, then this customer, then these goods, then everyone. Only one active rule exists per customer and goods pair. Tick one or more posted deliveries of one customer and choose Invoice the work done: the preview is the server's own plan and shows the lines, the total, and anything that blocks it (goods with no rate, a service without an income account, a customer invoiced in a foreign currency, which is made from the New Invoice form for now). Goods re-run after a first pass are not billed again. Posting makes an ordinary invoice through the normal invoice engine, with the customer's tax and terms; a delivery line can be on only one live invoice (a database guarantee, so two people invoicing the same delivery at once cannot both succeed); "invoiced" is derived from that link, so deleting the invoice frees the deliveries again. An invoiced delivery cannot be voided until its invoice is deleted. (lib/dyeing/rates.ts, lib/dyeing/rates-server.ts, lib/accounting/delivery-invoice.ts)

- Loss claims (Supply Chain, Loss Claims, `/supply-chain/loss-claims`) record compensation owed to a customer when the process loss on their lot goes above their tolerance. A claim is about ONE customer lot and only a loss above the tolerance can be claimed (never our own stock, never a loss within tolerance or with no tolerance set); each lot has at most one live claim. It keeps a snapshot of what was loaded, lost, the tolerance and the quantity above it, and shows if later batches have changed the lot's loss, without changing the claim. Stored statuses are Open, Agreed (an amount is agreed), Waived (the customer accepts the loss: nothing is credited) and Withdrawn (raised by mistake; the lot can be claimed again). A claim is only a record and posts nothing. Issuing the credit note for an Agreed claim makes an ordinary Credit Note through the normal credit-note engine: one service line for the agreed amount, no goods returned, so it moves no stock and reduces the income account of the service item chosen (a non-stock item with an income account; the reason is Other). The preview shows exactly that credit note first. "Credited" is derived from the link to the credit note: a claim can have only one live credit note (a database guarantee), a credited claim cannot be changed, and deleting the credit note with the ordinary delete frees the claim again (it returns to Agreed). A customer invoiced in a foreign currency is refused for now (use the ordinary credit note form). Raising, agreeing, waiving and crediting are admin actions. (lib/dyeing/claims.ts, lib/dyeing/claims-server.ts, lib/accounting/loss-claim-credit.ts)

- The customer stock statement (Supply Chain, Customer Stock Statement, `/supply-chain/customer-statement`) shows what one customer's goods did over a period, lot by lot, in quantity and lot numbers only (nothing is a value of yours): held at the start, received, converted (goods moved between lots by re-lotting or merging), handed back, process loss, and held at the end. Held at end = held at start + received + converted − handed back − process loss, where process loss is the share of the loss released with the goods handed back (delivering frees a lot by what went out plus that share, so the two columns together are exactly what the lot gave up). Each lot is checked against what it actually holds on the end date, and a statement whose lots do not add up says so and marks them rather than showing wrong figures. Any period works, including an earlier one (it shows the position as it was then), and the figures add per unit of measure, never across kg and metres. It prints (a landscape sheet with the customer's lot beside yours) to send to the customer. Goods in process (the second tab) shows, right now, where the goods still held are in the work: awaiting processing, planned, running, or finished and waiting to be handed back (finished goods include their share of the loss until handed back); if the records ever disagree the surplus is shown, never hidden. Both are read-only, from the movements, delivery lines and batches already recorded. (lib/dyeing/statement.ts, lib/dyeing/statement-server.ts)

- Batch reports (Supply Chain, Batch Reports, `/supply-chain/load-reports`) show how machine batches that finished in a period performed, from what finishing a batch records. By machine: batches, re-runs, quantity in and out, loss, fill (how full the batches were against the machine's largest), hours run, quantity out per running hour, and stoppage minutes. The same by formula (batches made with none are their own group) and by customer (your own stock is its own group), and re-runs by reason with the share of first-time batches that had to be run again for each. Loss is weighted by what went in (total lost over total put in), never an average of percentages. Quantities are never added across different units. A batch with no recorded run time adds its quantity but no hours, so it cannot inflate throughput. A batch counts in the period it finished in (read in UTC); a finished batch that never recorded figures (older than finishing with figures) is counted and named in a notice, not silently left out. Read-only, quantity only. (lib/dyeing/reports.ts, lib/dyeing/reports-server.ts)

- Right first time (the top block of Batch Reports, `/supply-chain/load-reports`) is the share of first-time batches that did not need doing again, for batches that finished in the period. A batch is right if it was never run again and no check on it ever failed; it is not right if it was run again (a planned, running or finished re-run; a cancelled one does not count) or if any check on it ever failed, even if a later re-test passed, because it needed a correction before release. A batch only on quality hold is left out of the percentage until decided and is shown as on hold. A batch run again twice counts as one miss. A re-run counts against the batch it re-ran whenever it happens, so the figure for a past period can fall if a batch in it is run again later. The block shows the percentage and by quantity per unit, why the others were not right (the cause of the first re-run, or Failed a check; faults in the goods the customer sent are labelled as such), a table by machine, formula or customer with the lowest first, and by month. A re-run needs a reason: Result off target, Uneven result, Recipe or dosing error, Machine fault, Contamination or stain, Damaged in process, Fault in the goods received, or Other. This is a different count from the re-runs table below it, which counts re-runs that finished in the period. Read-only. (lib/dyeing/rft.ts, lib/dyeing/rft-server.ts)

- The Processing workspace is a menu tab for an organisation that has the customer-owned stock module. Customer-Owned Stock, Customer Deliveries, Loss Claims, Customer Stock Statement and Customer Margin appear only there, not in Supply Chain; Machine Batches, Formulas, Work Centres and Batch Reports appear in both and keep whichever workspace the user came from. No address changed.
- Customer margin (Processing, Customer Margin, `/supply-chain/margin`, administrators only, needs the customer-owned stock module) shows, per customer, what the work on their goods earned after what it cost, for batches that finished in a period: the net amount invoiced on their deliveries, less credit notes for process loss, less the cost of the work that revenue paid for (ingredients plus cost to run). Cost is counted in proportion to how much of a batch's output has been invoiced; the rest is shown as cost not yet invoiced and is left out of the margin. A re-run is not billed again, so its cost is charged to the original job. Batches with no recorded cost are counted and named in a notice, because the margin is overstated by what they cost. Amounts are net of tax in the books' currency; a customer invoiced in a foreign currency has no delivery invoice link yet and shows no margin. Read-only and posts nothing. (lib/dyeing/margin.ts, lib/dyeing/margin-server.ts)

Tables (columns in generated/schema.md): `ap_items`, `item_skus`, `item_supplier_skus`, `item_identifiers`, `inventory_lots`, `inventory_lot_locations`, `inventory_movements`, `client_receipts`, `lot_relots`, `process_batches`, `process_batch_lots`, `customer_deliveries`, `customer_delivery_lines`, `service_rates`, `loss_claims`, `load_checks`, `loss_tolerances`, `formulas`, `formula_lines`, `formula_trials`, `stock_locations`, `stock_transfers`, `stock_transfer_lines`, `lot_allocations`, `inventory_posting_groups`, `posting_group_accounts`, `journal_entries`, `journal_lines`, `document_sequences`.

## Screens and routes
Pages: `/accounting/products` (Products & Services), `/supply-chain/adjustments`, `/supply-chain/transfers`, `/supply-chain/locations`, `/supply-chain/customer-stock` (Customer-owned stock: receive goods a customer owns, convert a lot into internal lots, plan machine batches), `/supply-chain/loads` (Machine batches: what is planned on each machine, start, finish or cancel a batch, choose a formula, print the weigh-out sheet), `/supply-chain/formulas` (Formulas: ingredient lists, trials, versions, approval), `/supply-chain/customer-deliveries` (Customer deliveries: hand finished goods back to the customer who owns them, print the delivery note, void, service rates, invoice the work done), `/supply-chain/loss-claims` (Loss claims: raise a claim for loss above tolerance, agree an amount, waive, withdraw, issue the credit note), `/supply-chain/customer-statement` (Customer stock statement: a customer's goods over a period by lot, print it, and goods in process right now), `/supply-chain/load-reports` (Batch reports: finished batches by machine, formula and customer, and re-runs by reason), `/supply-chain/margin` (Customer margin: revenue against cost per customer, administrators only), `/supply-chain/reorder`, `/supply-chain/dashboard`, `/accounting/reports/stock-status`, `/accounting/reports/stock-valuation`, `/accounting/reports/item-ledger`, `/accounting/reports/stock-vs-gl`, `/accounting/reports/lot-traceability`.
Routes: `/api/inventory/items`, `/items/[id]`, `/skus`, `/supplier-skus`, `/lots`, `/lots/[id]/genealogy`, `/locations`, `/transfers`, `/adjustments`, `/item-ledger`, `/reports`, `/reorder-suggestions`, `/relot`, `/merge-lots`, `/lot-lookup`, `/lot-labels`, `/api/customer-stock`, `/api/customer-stock/[id]`, `/api/production/batches`, `/batches/suggest`, `/batches/[id]`, `/batches/[id]/formula`, `/batches/[id]/weigh-out`, `/batches/[id]/complete`, `/batches/[id]/checks`, `/batches/[id]/rerun`, `/batches/loss`, `/load-checks/[checkId]`, `/loss-tolerances`, `/api/customer-stock/deliveries`, `/deliveries/available`, `/deliveries/[id]`, `/deliveries/invoice`, `/rates`, `/rates/[id]`, `/claims`, `/claims/[id]`, `/claims/[id]/credit`, `/statement`, `/wip`, `/api/production/load-reports`, `/api/production/margin`, `/formulas`, `/formulas/[id]`, `/formulas/[id]/status`, `/formulas/[id]/version`, `/formulas/[id]/trials`, `/formula-trials/[trialId]`, `/api/accounting/stock-vs-gl`.

## Ask the user when…
- A line names an item that matches several items (names are unique per org, but SKU or supplier names can look alike): confirm which.
- The pack or unit on a paper bill is not obviously the item's base or a configured supplier unit (cartons vs pieces, kg vs lb): ask which unit and how many base units it holds. Never assume a conversion across unit dimensions.
- A supplier bill line has an item that does not exist yet: ask whether to create it and as which kind (stocked or not). Kind changes accounting and cannot be changed after stock moves.
- A purchase document with stocked items has no receipt or PO to match: a Bill with a stocked item creates stock itself. Ask whether goods were already received on a goods receipt (billing from the receipt avoids double-counting stock).
- The price on the bill differs from the receipt price: ask whether to bill at the invoice price (the difference goes to purchase price variance and part into lot cost).
- A return: ask whether goods physically came back (stock moves) or it is a price credit only.
- A count or a write-down: ask the reason and whether it is opening stock or a correction.
- Two lots or locations could satisfy a request and the user cares which (expiry, quarantine): ask.

## Never do / the system refuses
- Never type an account on a stocked item line. Posting derives it from the item's posting group; on Invoice, SalesReceipt, CreditNote and RefundReceipt a line with no item is refused. Bill, Expense and VendorCredit may still carry plain account lines, which cannot be stocked items. (lib/accounting/documents.ts `ITEM_ONLY_SALES_TYPES`)
- Never post a manual journal, opening entry, deposit or transfer to an account mapped to an inventory role (Raw materials, Semi-finished, WIP open orders, Finished goods stock): refused, because the balance must equal stock. (lib/ledger.ts `assertNoControlAccounts`)
- Never issue, sell, ship or consume stock that does not exist, and never cost a shortage at a typed price.
- Never raise a lot's cost by write-down; never count a lot below its allocations.
- Never void or delete a document whose created stock has been used; delete the later document first.
- Never change an item's base unit or kind once it has stock movements.
- Never invent a unit conversion across mass, volume, count and length.

## Known gaps, not built
- A purchase document's lot creation catches and logs an error instead of failing the document (lib/accounting/documents.ts `commitDocumentInventory`: `.catch(e => console.error("[inventory receipt]", e))`). The goods-receipt path was fixed to void on lot failure; this Bill/Expense path was not. An agent that posts a stocked bill should check afterwards that a lot exists.
- No landed-cost account, no sales-discount account, no standard-cost variances.
- A document line is converted to base units only when it carries its unit factor (`unitsPerOrderUnit`, via `baseQtyOfLine`); otherwise its quantity is read as already in base units. Always check the unit before posting a line by hand.
- Opening stock one item at a time; no bulk opening-stock import.
- Stock counts need the Manufacturing module, so an Accounting-only org cannot reach them.
- `apItems.unitCost` and `unitPrice` are still floating point columns.
- Bill-from-receipt in foreign currency can leave a one-cent rounding residual on the clearing account.

## Discrepancies
- CLAUDE.md says a count handles "one item per count". The code accepts several lots and several found-stock items in one count and sums per item (lib/inventory/adjustments.ts). Treat multi-item counts as allowed.
- CLAUDE.md describes job-work wastage as posting to Inventory Adjustments in the job-work header comment; the code posts wastage to Scrap & yield loss and yield gain to Production variance (lib/inventory/jobwork.ts `closeJobWorkOrder`). See chapter 41.
