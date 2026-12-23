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

---

# Proactive operations layer (agreed order, before the delivery challan)
1. Equipment and process routes. 2. Pre-flight and scheduling. 3. In-process controls, then challan and testing report.
The existing delivery note covers dispatch meanwhile.

## Already built (extend, do not duplicate)
Machines with min/max load, liquor ratio, hours per batch, hours a day, identical units; batch schedule; downtime;
dyes-and-chemicals shortage and held batches on the Dyehouse Dashboard; Pass/Hold/Fail checks on a batch; shade depth (light, medium, dark).

## Section 1: Equipment and process routes (for approval, not built)

### Machines (Work Centres), three added fields
| Field | Values | Used for |
|---|---|---|
| Does which step | Dye, Hydro, Slit, Dry, Stenter, Compact, Peach, Brush | Offering only machines that can do a step |
| Fabric form | Tube, Open, Both | Not offering an open-width machine for tube cloth |
| Changeover to a lighter shade (minutes) | Organisation's own figure | Sequencing in Section 2 |

### Routes (the organisation edits them; two to start)
| Route | Steps |
|---|---|
| Tube finish | Dye, Hydro, Dry, Compact |
| Open width | Dye, Hydro, Slit, Dry, Stenter, Compact |

- A dye lot takes its route from the required finished width form (tube or open), already captured at receiving. It can be changed.
- A finish asked for (Peached, Brushed) adds its step. Where it sits must be confirmed by the dye house.
- Pre-treatment is treated as part of the Dye step (same vessel). To confirm.
- The job card prints the route with a box per step.
- Lines with no required width (tape, cord) take Dye, Hydro, Dry.

### To confirm with the dye house
1. Is pre-treatment ever done in a separate machine?
2. Where does peaching sit: before stenter, or last?
3. How long is a boil-out on each machine?
4. Do any lots go tube first and are slit later?

### Sources (student reports, slides and patents, not standards)
- https://www.scribd.com/document/505429739/2-Industrial-Attachment-Final-Draft
- https://www.slideshare.net/slideshow/parameter-of-finishing-process-in-knit-dyeing/32760124
- https://link.springer.com/article/10.1007/s10696-024-09541-1 (light-to-dark sequencing)
- Peaching position and boil-out times: nothing found.

## Section 1 approved, with these locked
1. **Slit** only when grey form is Tube and required form is Open. Open grey never goes to slitting.
2. A machine can do **several steps** (slitter with hydro, stenter drying and heat-setting).
3. A route is picked by **Process, Type (fabric or trim), Form and Lycra**; the most specific wins. Trims and wash-only: Dye/Wash, Hydro, Dry.
4. A route may have **steps before Dye** (heat-set for Lycra, peaching); peaching may also sit before final compaction.
- **Each line has its own route**, sharing the Dye step: one lot can hold Lycra rib, jersey and tape, which finish differently.

## Section 2: Scheduling and pre-flight (for approval, not built)

### Order on a machine
The batch schedule gains an order within each day (today it has none).
- **Suggest order**: light, then medium, then dark; inside a depth, earliest Expected Completion Date.
- A lighter shade after a darker one adds that machine's changeover minutes to the day, including from the previous day's last batch.
- A batch that the order would make late is flagged; the planner decides.

### Dyes and chemicals: needed soon
For planned batches with a formula dated within a set number of days (the organisation's own, default 2):
need, less what is free in own stock, shared by date order. A shortfall shows on the schedule and the dashboard.
This is a **soft** reservation: nothing is locked, so it never blocks other use of the stock.

### Pre-flight, shown when Start is pressed
| Check | Effect |
|---|---|
| Lab dip pending | **Blocks.** An admin may override with a reason (today it only warns) |
| Dyes or chemicals short | Warns |
| Previous batch on this machine was darker | Warns: boil out first; records it was done |
| Under the machine's smallest batch | Warns |
| No formula on the batch | Warns |
| A step before Dye not yet done | Warns (until progress is tracked in Section 3) |

The same checks apply on the Floor Station. A floor login cannot override the lab dip.

### To confirm with the dye house
1. Should a shortage block Start, or only warn?
2. Are some machines kept for light or dark shades only?

## Section 2 approved, with these locked
1. The lab dip block applies only where the process **requires a lab dip** (organisation's setting; off for wash-only) and never to **sample** lots.
2. **Boil-out done** is time-stamped on the machine and clears its last shade.
3. No formula shows **"No formula (chemicals unchecked)"**; it never passes silently.
4. A chemical shortage only warns. Machines get **Allowed shade depths** (light, medium, dark; all by default).

## Section 3: In-process controls (for approval, not built)

### Route progress
Each line in a batch moves through its own steps after the shared Dye step. The Floor Station shows the next step; Done records operator, time and machine.
Lot status gains **Finishing**, by the slowest line.

### Wet shade check, before the bath is drained
| Result | Effect |
|---|---|
| Match | Dye step can be completed |
| Top-up | Records what was added; check again |
| Hold | Waits; lot reads Held |
| Reject | Plan a re-dye |

- The bath cannot be completed without a **Match**. A supervisor may override with a reason.
- A top-up counts against Right First Time.
- **New:** a top-up can add a chemical that is not on the formula, and it is used up and costed with the batch. Today only formula items are accepted.

### Finishing settings (stenter, compactor)
Recorded: temperature, speed, overfeed, set width. Measured after: GSM, width, shrinkage length and width, spirality.
- A repeat of the same material, process, required GSM and width on the same machine is **pre-filled from the last run that passed**.
- GSM or width outside the organisation's tolerance suggests Hold.

### Where quantities are recorded
Chemicals are used up when the bath is completed. **Finished rolls and kg are recorded per line at its last step**, not at drain, when the cloth is still wet.
This is what the delivery challan reads. It changes today's single Finish step, which records in and out together.

### To confirm with the dye house
1. Who passes the wet shade: dyer, lab or supervisor?
2. Which finishing settings do operators actually write down today?

### Sources (slides and guides, not standards)
- https://www.slideshare.net/slideshow/stenter-machine-amp-heat-set/72889871
- https://www.slideshare.net/sheshir/compactor
- Nothing found on a shade check before draining; the design follows the dye house's own practice as described.
