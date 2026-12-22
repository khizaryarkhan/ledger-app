# Co-Manufacturer receiving and rework returns (agreed with the product owner, 22 Dec 2026)

Users: a dyeing house (the app's organisation) receiving fabric and trims that belong to exporters (app "customers").
Documents exchanged: exporter's gate pass in; dyer's delivery challan and testing report out.
**Custody only: nothing here may post to the ledger, carry a cost, or change the organisation's own stock.**
On screen say "Exporter's gate pass no." and "Expected Completion Date" (rename "Promised date" everywhere in Co-Manufacturer).

Already live: customer materials built from picks (`lib/dyeing/material-spec*.ts`, migration 0173).
Today's receiving: `components/customer-stock/receive-drawer.tsx`, `lib/dyeing/owned-stock-server.ts`, `ownership.ts`,
`rolls*.ts`, `job-card*.ts`, one owned lot per line. Keep voiding, re-lot, merge, batches, statement and deliveries working.

## Slice 1: receiving

### Gate pass header (once per delivery)
Exporter (required), exporter's gate pass no. (required), gate pass date (required), received on (date and time, default now),
Expected Completion Date (optional), vehicle, driver (optional), photo (optional upload, access-controlled like
`document_attachments`), remarks. There is NO "arrival type" field: rework has its own screen.
- Receipt number stays the existing `CRN-` series, not editable.
- The same gate pass number from the same exporter cannot be received twice: compare ignoring capitals and spaces,
  ignore voided receipts, enforce with a database unique index. Rework returns (slice 2) share this rule.

### Lines (one per material and shade)
Material (customer materials, required; inline add may open the existing material drawer), Shade (required, from that
exporter's shade records, add new inline), Process (optional: Reactive, Disperse, Vat, Direct, Sulphur, Acid, Pigment,
Wash only), Finishes (optional, several: Peached, Brushed, Softened, Compacted), PDO number, style number, exporter's
reference (optional text), Dye lot (optional, pick or create now or later), Expected Completion Date (from header, editable),
required GSM and required width, grey GSM and grey width (all optional; each width has Tube / Open and is in inches).
- A new line copies the one above.
- The exporter's own lot number is no longer required (keep the field optional).
- Remove today's "Gross" field from the screen.
- Trims (material spec type `trim`): hide GSM, width and the reachability check.
- Dye lot: a number the dyer assigns (e.g. `7817-E`), unique per organisation. One dye lot = one exporter + one shade, and may
  cover several lines/receipts (fabric, rib, tape). Once a machine batch has started on a lot in it, a line's dye lot cannot change.
- The shade name and completion date must also land on the lot's job card so job cards, batches, schedule and dashboard keep working.

### Shade records (one per exporter colour)
Exporter, colour name (required), depth Light / Medium / Dark (required), Pantone code optional (`NN-NNNN` plus suffix TCX,
TPG or TSX), match against optional (Pantone, exporter's swatch, approved lab dip).
- Same name twice for one exporter is refused, ignoring capitals and spaces (database index). Near spellings
  ("Camphire Smoke" vs "Camp Fire Smoke") ask "did you mean?" and may be saved anyway.
- Import by pasting rows from Excel (name, depth, code, suffix), with a preview, like `part-numbers-bulk.ts`.
- Do NOT bundle any Pantone colour list, names or colour values: users type codes from their own book.

### Rolls and weights (per line)
Rolls on gate pass (required, >= 1), weight on gate pass kg (required, > 0), method Total (default) or roll by roll,
rolls received (required >= 1, counted when roll by roll), weight received kg (required > 0, summed when roll by roll).
- Both gate pass and received figures are stored; received never overwrites gate pass. The lot's quantity is the received weight.
- Show the difference in kg and %. A difference above the organisation's limit (setting, default 1%) or a roll count
  mismatch is highlighted and needs a reason (Short rolls, Extra rolls, Scale difference, Other + note). It still saves.
- A line received as Total can be split into rolls later while no batch holds it (the existing roll list; rolls must add up to
  the received weight; correcting the weight needs a reason and keeps the old figure).
- Roll entry: type a weight, Enter, next roll.

### Can the required GSM be reached? (warning only, never blocks)
ratio = (greyGsm x (1 - loss%) x greyWidth) / (requiredWidth x requiredGsm), where a Tube width is doubled first.
ratio is the length factor needed: < 1 shorten, > 1 lengthen.
- Organisation settings per process (admin): weight loss %, max shorten %, max lengthen %.
- With settings: "Reachable" within the limit, "Borderline" when in the last quarter of the limit or up to a quarter beyond,
  "Unlikely" further out. Also show the GSM reachable at that width. Without settings (or no process): show only the length
  change needed, with loss taken as 0 and saying so, and give no verdict. Never invent limits.
- Pure, tested function. Show it live on the line.

### Stored, not used yet (for the delivery challan stage)
Per exporter: wastage basis = gate pass weight or received weight (default received).

## Slice 2: rework returns (separate screen)
Header: exporter, gate pass no. and date (shares the duplicate rule), received on, Expected Completion Date, photo, remarks.
Lines: original delivery line or dye lot (search by lot number), material and shade (filled from the original), rolls and
weights as above, reason (Shade re-matching, Laser problem, GSM or width, Stain or spot, Damage; admin can add), whose fault
(Dyer, Exporter, Under review = default), work needed (Re-dye, Re-finish, Wash, Inspect first).
- Goods go back against the ORIGINAL lot so they can be batched again as rework (use the existing re-run concept,
  `process_batches.rerun_of_id`); they are not a new order. The customer stock statement must still balance, showing rework
  returns as their own column.
- Returning more than was delivered less earlier returns is a warning that needs a reason, never a hard block.
- Goods delivered before the app: typed lot number, then material and shade become required pickers; marked "no original".
- Not billed unless an admin marks the fault as the exporter's and chooses to charge (store the choice; invoicing it is not
  part of this slice).
- Rework weight and wastage are kept apart from first-pass wastage in every report. No ledger entry of any kind.
- Voidable while untouched.

## Not in these slices
Delivery challan changes, testing report, per-exporter test requirements, GSM history learning, fabric-level overrides,
Pantone licence.
