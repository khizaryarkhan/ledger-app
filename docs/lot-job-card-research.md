# Dye lot and job card: research and recommended design (23 Dec 2026)

Status: for review. Nothing is built.

## How far to trust this
- No standard for dye lots or job cards turned up. Sources are training pages and software vendors' guides.
- No page explains how lot numbers are assigned.
- SAP and Datatex detail could not be read. SAP documents general batch splitting, not dye-house practice.
- ISA-88 (batch control standard) covers recipe, batch and batch record in general. Nothing found applies it to dyeing.

## What the sources say
- A batch card goes to the dye floor with the rolls, the processes and the order it serves (textilelearner).
- Typical card fields: order, colour, yarn count and lot, stitch length, diameter, machine, roll numbers and weights (textilelearner);
  fabric lot, batch weight, machine, liquor ratio, route, due date (emanage).
- Grey fabric is divided by machine capacity into equal ropes, keeping the number of batches for one shade as low as possible (textilelearner).
- Ribs, collars and cuffs are spread equally across the ropes (textilelearner).
- Corrections, topping, stripping and re-dyeing are recorded on the same batch with a reason (emanage).
- Shade varies between machines and runs even with the same recipe; rolls of one lot are kept together through cutting.

## What the exporter's and dyer's documents show
- One lot number covers body fabric, rib and tape (7817 E).
- One order runs as several lot numbers (AT 195: 8558, 8559, 8560).
- The challan reports rolls, grey weight, finished weight and wastage per fabric line, totalled per lot.

## Recommended design: four levels, never mixed
| Level | What it is | Changes? |
|---|---|---|
| Received line | What arrived on a gate pass: rolls, weights, GSM | Never altered by planning |
| Dye lot | The job: one exporter, one shade, one process. Owns the job card and the number both sides quote | Locked once dyeing starts |
| Batch | One machine run of part of a dye lot | Planned, running, done |
| Delivery line | Finished rolls and kg going back, per fabric per dye lot | Voidable |

### Rules
1. A dye lot takes a quantity (rolls or kg) from received lines. Splitting is an allocation, so the received line and its gate pass figures stay whole.
2. Gate pass weight is shared out in proportion to the weight allocated.
3. A dye lot runs in one batch where the machine allows. More than one batch is warned, for shade.
4. When a lot needs several batches, each batch gets its share of body and rib together.
5. One batch never holds two dye lots.
6. Re-dye keeps the dye lot number and is a new batch linked to the original (already built as a re-run).
7. Additions during dyeing are recorded on the batch with a reason.

### Job card (one per dye lot, printed)
- Header: lot number, exporter, order and style references, shade with Pantone code, lab dip status, process, finishes, completion date.
- Fabric lines: material, rolls, kg, grey GSM and width, required GSM and width.
- One block per batch: machine, weight, liquor ratio, water, recipe, ropes, operator, start and end, additions.
- Results: finished rolls and kg, GSM, width, shrinkage, shade check.

### Status (worked out, never typed)
Waiting for lot, Planned, Dyeing, Dyed, Finishing, Checked (passed, hold, failed), Ready, Part delivered, Delivered.
Finishing is not tracked today and needs a simple step.

## Gaps in the app today
| Need | Today |
|---|---|
| Split a received line across lots | Only by converting stock, which drops gate pass figures |
| Plan batches from a dye lot, body and rib together | Batches are planned from stock lots, unaware of dye lots |
| One job card per dye lot | One per received line |
| Liquor ratio and water per batch | Not recorded |
| Finishing step | Not tracked |

## To confirm with the dye house
1. When is the lot number given, and what does the letter in 7817 E mean?
2. Can one dye lot hold two processes (reactive body, washed tape)?
3. Is rib always dyed in the same bath as its body fabric?
4. Do they record liquor ratio per batch?

## Sources
- https://textilelearner.net/batching-process-in-textile/
- https://emanage.in/dyeing-erp-recipe-batch-control
- https://emanage.in/emanage-dyeing-erp
- https://en.wikipedia.org/wiki/Batch_dyeing
- https://help.sap.com/docs/SAP_ERP/bfece09273bd474d82fdd97bae070c25/5d02b753128eb44ce10000000a174cb4.html
- https://www.isa.org/standard/isa-88-00-01

---

## Locked rules (approved after review, 23 Dec 2026)
These replace "Rules" and "Status" above where they differ.

1. A dye lot takes rolls or kg from received lines. The received line is never altered.
2. Gate pass weight is shared in proportion, to 2 decimals. The part that empties a line takes gate pass weight minus the earlier parts,
   so the parts always add back exactly. Earlier parts are never recalculated.
3. Body, rib and trims normally share a batch. Separate batches under one dye lot are allowed (smaller machine, Lycra, tape),
   with a shade warning. One batch never holds two dye lots.
4. Lot status is the least advanced stage of all its weight, with a count: "Dyeing · 1 of 2 dyed". Weight not yet in a batch counts as Planned.
   A Hold or Failed check overrides it: "Held · 1 of 2". Ready only when every part is finished and passed.
5. A rework return on a delivered lot reads "Rework · <stage>" until it is delivered again. Rework wastage stays apart from first-pass.
6. An internal re-dye before delivery is not "Rework": the lot shows that batch's stage.
7. The lot number is suggested automatically and can be overwritten until dyeing starts. It is unique in the organisation.
   Next number = last one used for the same process plus one, keeping its letters (7817 E to 7818 E, kc 4927 to kc 4928).
   First use of a process: typed. (The two formats are the reviewer's reading of the challans.)

## Screen 1: Dye Lots (for approval, not built)

### List
Co-Manufacturer > Dye Lots. Two tabs.
- **Waiting for lot**: received lines with quantity not yet in any lot. Columns: gate pass, date, exporter, material, shade, process,
  rolls left, kg left, Expected Completion Date. Tick lines of one exporter and shade, then "Make dye lot".
- **Dye lots**: lot no., exporter, shade, process, rolls, kg, Expected Completion Date, status. Late and Held stand out.

### New dye lot (side drawer)
| Part | Contents |
|---|---|
| Header | Lot number (suggested), exporter and shade (shown), process, Expected Completion Date, lab dip |
| Lines | One row per received line: material, gate pass, free rolls and kg, **take** rolls and kg (starts at all), share of gate pass kg |
| Add line | Only free lines of the same exporter and shade |
| Footer | Total rolls and kg, Cancel, Create dye lot |

- A roll-listed line is taken by ticking rolls; its kg follows.
- Taking more than is free is refused. Lines of different processes are refused.
- Editable until a batch starts. After that lines are locked; lab dip and Expected Completion Date stay editable.

### Data
New allocation record (dye lot, received lot, rolls, kg, gate pass kg). Existing single dye lot links move into it.

## Edge cases locked (approved with Screen 1)
- **Rolls and kg together.** A line with a roll count asks for both. They reach zero together, on what is taken and on what is left.
  A line with no roll count (tape, dori by weight) asks for kg only.
- **Lot number.** Spaces and case are ignored (7817E = 7817 E), as the app already does. Unique across ALL lots, delivered ones included,
  because a rework return comes back to the old number. Only a deleted draft frees its number.
- **Free quantity and undo.** Waiting for lot shows "210 / 420 kg free". Quantity in a lot cannot be converted or merged.
  Before a batch starts, lines can be removed or the lot deleted; its planned batches are cancelled after a confirmation.

## Screen 2: Job card and batch planning (for approval, not built)
The dye lot's own page.

**Header**: lot number, exporter, shade and Pantone code, process, finishes, Expected Completion Date, lab dip, status, Print job card.

**Fabric**: material, rolls, kg, grey GSM and width, required GSM and width, GSM reach warning.

**Batches**: one card each: machine, lines in it (rolls, kg), total kg, fill %, liquor ratio, water litres, formula, planned date, status.

- **Suggest batches**: fewest batches that fit the chosen machine, each with the same share of every line, whole rolls only.
  The user can change anything.
- **Liquor ratio** starts from the formula and can be changed per batch; water and per-litre amounts follow.
- **Warnings, never blocks**: more than one batch; different machines or liquor ratios in one lot; trims or rib apart from the body;
  over the machine's largest or under its smallest load (existing rules still apply).
- **Start** is on each batch. A lab dip still pending warns.
- Lines in a dye lot are batched only from this page. Goods with no dye lot are planned as today.

**Printed job card**: header, fabric table, one block per batch (machine, weight, ratio, water, weigh-out, operator, start, end,
additions) and blank boxes for finished rolls, kg, GSM, width, shrinkage and shade check.

### Changes needed underneath
A batch records its dye lot; a liquor ratio per batch; drawing limited to what the dye lot holds of each line.

## Batch planning cases locked (Screen 2 approved)
1. **Liquor ratio** defaults from the machine, then the formula; editable per batch. Machines have no ratio field today, so add an optional one.
2. **Unbatched** shows rolls and kg left per fabric line. A batch that would take a line past the dye lot's quantity cannot be saved.
3. **Suggest never cuts a roll.** With fewer rolls than batches (one roll of twill tape), they go into the earliest batches with room,
   with the usual shade warning. Kg follows rolls.
4. **Re-dye and rework batches** are labelled ("Re-dye of Batch 1", "Rework · RWR- number, gate pass number") and are left out of the
   Unbatched and over-allocation sums. They still count in the lot's status.

Next: build Dye Lots and the job card (Screens 1 and 2), or design Screen 3 (finishing and delivery challan).
