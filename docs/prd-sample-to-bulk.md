# Sample to bulk: two receiving routes, colour approvals, QR code and history

**Status:** design for review, 29 Dec 2026. Slices 1 and 2 are built. One change from section 5.3: a dip holds its own amounts, and the formula is created only when the customer approves.
**Source:** one conversation with a person who knows the dyeing floor (not management), plus our discussion of it. Section 13 lists what still needs a second opinion.
**Rule carried over from `prd-receiving.md`:** customers' goods are custody only. Nothing here posts to the ledger or changes our own stock.

## 1. The idea in one page

A customer sends a **sample** first. The lab finds out what the fabric really is, works out a formula on about 10 g, and sends dyed samples back until the customer approves. That approval is kept as one permanent record, a **colour approval**, and the customer gets a card with its **QR code**. When the **bulk** fabric arrives, the store scans the code and only counts rolls and weights. The fabric goes straight to planning with its formula already attached. A year later, the same record shows the lab everything that was done before.

```
SAMPLE   Receive sample -> Test fabric -> Formula and dip -> Customer answers -> COLOUR APPROVAL -> QR card
                                              ^                   |                     |
                                              +---- adjust -------+                     |
                                                                                        v
BULK     Scan or choose -> Rolls and kg -> Does it match an approval? -- yes -> Plan -> Dye -> Finish -> Deliver
                                                      |                                   |
                                                      no                                  +-> results go back on the approval
                                                      v
                                          Waits. Lab takes a cutting -> sample route -> released to Plan
```

**Success looks like this**
- Bulk with an approval is received with a scan plus gate pass, rolls and kg.
- Nobody enters the customer's approval in two places.
- The lab sees earlier work on a fabric and shade without searching.
- No bulk is dyed by accident without an approved shade.

## 2. Words used on screen

| Word | Meaning |
|---|---|
| **Sample** | A small piece from the customer, received to get an answer. Never counted as customer stock. |
| **Fabric test** | The lab's finding of what the fabric is: composition, GSM, width, construction. |
| **Lab dip** | One small dyed piece sent to the customer. A **round** may hold several options: A, B, C. |
| **Colour approval** | The permanent record for one customer, one shade and one main fabric. |
| **Approval card** | The printed card with the QR code that the customer sends with bulk fabric. |
| **Confirming dip** | One dip with an old formula, to check that it still gives the approved shade. |

## 3. What exists and what is reused

| Need | Today | Decision |
|---|---|---|
| Fabric identity | Customer materials are built from picks, with a key that makes exact repeats impossible | Reuse. This is what makes "same fabric" an exact match |
| Shade | One record per customer colour, with depth and standard | Reuse |
| Expected bulk kg | Customer orders, with kg per colour and fabric | Reuse. The QR code does **not** keep a second count |
| Formula | Versions, % of weight or per litre, customer trials | Reuse the formulas. Dips get their own table (section 5.3) |
| Bulk receiving | Gate pass, order fill, roll by roll | Reuse the same drawer and the same server path |
| Dyeing without approval | A pending lab dip blocks the start of a batch; an admin may override with a reason | Reuse this one gate. Do not build a second |
| Bulk results | Bath additions, re-runs, finished weights, testing reports | Reuse. History reads them; nothing is copied |

Four facts in the code shaped this design:
1. **A formula on trial can still be edited**, and a trial does not keep the amounts it was made with. Round 1's amounts are lost when round 2 is adjusted. Each dip must therefore freeze its own formula.
2. **An approved formula accepts no more trials.** A confirming dip a year later could not be recorded, so dips cannot live only under a formula.
3. **An order has one lab dip per colour, not per fabric.** A body fabric and its rib can share a colour, so an approval must be able to cover several fabrics.
4. **Only an admin can create, edit or approve a formula.** A lab user can record a trial's answer but not finish the job. Section 9 changes this.

## 4. Receiving

One **Receive** button. It first asks **Sample or bulk?** A scanned approval card answers that by itself. A returned (rework) delivery keeps its own screen.

### 4.1 Sample
| Field | Required | Note |
|---|---|---|
| Customer | Yes | |
| Received on | Yes | Today by default |
| Colour wanted | Yes | An existing shade, or a name plus the standard and number. A colour reference with no fabric is allowed |
| Fabric, as the customer describes it | No | Free text, kept as written |
| Fabric | No | Picked only if the store is sure. Blank shows as **Not known yet** |
| Size or weight | No | Grams |
| Physical colour standard received | No | Tick, and where it is kept |
| Customer's reference, needed by, photo, note | No | |

- Number series `SMP-`. No gate pass is needed.
- A sample is not an inventory lot. It cannot be put in a dye lot, delivered, billed, or shown on the customer's stock statement.
- It appears at once on the **Lab** list in My Work.
- A mistake is cancelled with a reason. It is not deleted once a test or dip exists.

### 4.2 Bulk
The current drawer, with one new thing at the top: **Scan the approval card, or choose the approval**.

- The scan finds the customer, fabric, shade and formula. The app then looks for open order lines with that customer, fabric and shade:
  - **one**: it is filled in, with the kg still to come;
  - **several**: the store chooses;
  - **none**: the line is filled from the approval, with no order.
- The store enters gate pass number and date, rolls on the gate pass, weight on the gate pass, and what was counted and weighed. **The gate pass figures stay required**, because the difference between them and what arrived is how short deliveries are proved.
- One truck may carry several approved colours: each scan adds a line.
- The same card is used for every truck.
- With no card, everything works as it does today.

**Quick check at the gate.** The line shows the approved fabric and its tested GSM, with one question: **Does this look like the approved fabric?** Yes, No, or Not checked. If a grey GSM is entered and differs from the tested GSM by more than the limit, the app suggests No.
- **No** sends the lot to the lab with the reason.
- **Not checked** is allowed and is shown to the planner. It never blocks.

### 4.3 The route is decided by the approval
Work this out when it is needed. Do not store it.

| What arrived | Approval found | Goes to |
|---|---|---|
| Sample | n/a | Lab |
| Bulk | Current, and not marked "No" | **Planner** |
| Bulk | Needs renewing | **Lab**, for a confirming dip. The planner sees it as waiting |
| Bulk | None, or marked "No" | **Lab**. The lab takes a cutting, which becomes a sample linked to that lot |
| Bulk, process that needs no lab dip (for example wash only) | n/a | Planner |

Bulk is always **received**, whatever the route: the truck is at the gate. Only dyeing waits. When the approval is given, the lot moves to the planner's list by itself. How firmly it waits depends on the setting in section 8.

## 5. The lab

### 5.1 Lab list
In order: samples to test, formulas to prepare, dips to send, answers awaited (with days waiting), approvals to renew. Bulk that is already here and waiting comes first, because it holds up a customer's delivery.

### 5.2 Fabric test
Recorded against a sample or a received bulk lot: composition (fibre and %), construction, yarn, GSM, width, method, tested by, date, note.

- The lab then **confirms** the fabric or **chooses the right one**. What the store first wrote is kept and shown as "Received as ...".
- If no material matches, the material drawer opens filled from the test. The current "similar material" check still applies.
- A test is never edited after it is saved. A new test is a new revision.
- **Correcting a sample** changes only the sample.
- **Correcting a received bulk lot** is allowed only while nothing has been taken from it: no dye lot, batch, delivery, re-lot or merge. The lot and its stock movements change together in one transaction and the change is audited. Later than that, the store voids the receipt and receives again.
- If the lot came against an order line for a different fabric, the user must choose another line of that order or take the lot off the order. The app never keeps a link that no longer matches.

### 5.3 Formula and lab dips
- The lab starts from a match in the history (section 7), from any approved formula, or from blank.
- **Lab weighing sheet**: enter the sample weight (10 g by default) and it prints each amount in **grams**, and for small amounts also the **ml of stock solution** at a strength the lab enters. Example: 0.5% on 10 g is 0.05 g, or 5 ml of a 1% solution.
- These amounts must be worked out before any rounding. The batch sheet keeps six decimals of a kg, which is only 0.001 g, too coarse for the smallest dyes on 10 g.
- A **round** has one or more options (A, B, C), each with its own formula. On saving, each option **freezes** the formula amounts used.
- For each option: grams, liquor ratio, photo, where our half of the swatch is kept, note.
- Lab dyes are not taken out of stock. The amounts are tiny, and a monthly stock adjustment covers them.

**The customer's answer**, per option: **Approved**, **Adjust** or **Rejected**, with who said it, the date, and a reason from a list (too light, too dark, too red, too green, too blue, too yellow, duller, brighter, uneven, other) plus a note. A new round copies the option chosen to continue from.

### 5.4 One approval, recorded once
Pressing **Approved** on an option does all of this in one transaction:
1. creates or renews the colour approval;
2. approves that formula version and makes it the approval's current formula;
3. marks the lab dip approved on the customer's open order colours that the approval covers;
4. releases the dye lots waiting for it;
5. closes the sample.

Approving on the order page or on a dye lot stays possible for a customer's verbal yes. It then asks which dip was approved, so that the record still exists. "Approved, no dip recorded" is allowed and is shown as such.

## 6. Colour approval and QR code

**One record per customer, shade and main fabric.** It can also **cover** other fabrics such as rib, collar or cuff. An order colour counts as approved when every fabric under it is covered.

Status is worked out, never stored: **Current**, **Renew** (older than the limit), **Withdrawn**.

**What the customer approves is the shade, not our formula.** The lab may later improve the bulk formula under the same approval without asking the customer. The change needs a reason, and the old formula stays in the history.

**The card**: QR code, approval number (`CA-`), customer, shade name and standard, fabric, approval date. It prints on A6 or as a label, and can be downloaded as a picture to send by phone. It never shows the formula.

**The code** is a web address ending in a long random value.
- It identifies the approval and says nothing else. Opening it without signing in shows only the sign-in page.
- Signed-in staff of that dye house go straight to receiving with the line filled. Staff of any other organisation see "not found".
- A phone camera, a USB scanner and typing the `CA-` number all work.
- A withdrawn or replaced card says so by name instead of failing silently. An admin can issue a new code; the old one then stops working.

## 7. History: "you did this before"

Shown by itself on the sample, the fabric test, the formula, and on received bulk, as soon as the fabric and shade are known. It can also be searched under **Colour history**.

| Order | Match | Shown as |
|---|---|---|
| 1 | Same customer, fabric and shade | **Done before.** Use this formula |
| 2 | Same customer, fabric, and the same standard number under another shade name | Probably the same colour |
| 3 | Same fabric, same depth | A starting point |
| 4 | Same standard number, different fabric | A guide only |

Matches 3 and 4 may come from another customer. They show the formula to lab staff, with the other customer's name hidden from anyone who is not an admin. Nothing from another customer is ever printed.

**Each entry shows**
- fabric tests;
- every round, including rejected ones with the reason;
- the current formula, and every version before it;
- **what happened in bulk**, for each batch: kg, machine, dyes added at the bath, shade checks, re-runs and why, loss, testing report result;
- photo and where the swatch is kept, with the reminder that colours are judged on the swatch, never on a screen.

**Learning from bulk.** When dyes were added at the bath, the entry offers **Make a version from what was dyed**. It adds those amounts to the formula as a % of the batch weight and opens a draft for the lab to check. It never changes a formula by itself.

### Renewing an old approval
- A setting, **Approvals need renewing after** (months). Blank means never.
- **Recent**: used as it is.
- **Older**: the lab records one confirming dip with the current formula and compares it with the kept swatch. **Match** renews the approval. **Does not match** opens a new round starting from the old formula.
- Whether the customer must also agree is a second setting. By default the lab renews alone.

## 8. Planning and dyeing

- The planner's list shows bulk with a current approval as ready. Making the dye lot carries over the shade and an approved lab dip.
- When batches are planned, the approval's current formula is **already chosen**. It replaces today's suggestion, which is the last formula used on that shade. The planner can change it.
- A dye lot holding fabrics under different approvals uses the formula of its main fabric and says so.
- The dye master sees the approval, the swatch place and earlier bath additions on the batch.
- **Bulk with no approval**, by setting:

| Setting | Effect |
|---|---|
| **Off** (default) | As today: nothing new is asked, and all bulk goes to the planner |
| **Warn** | It also goes on the Lab list, and the planner sees "No approved shade" but may continue |
| **Hold** | The dye lot starts as lab dip pending, so the existing gate stops the batch. An admin may start it with a reason |

The default is Off so that nothing changes for an existing organisation until it chooses.

## 9. Who does what

| Action | Who |
|---|---|
| Receive samples and bulk | Any user who can receive today |
| Test fabric, record dips, record the customer's answer, renew | Any user who can record formula trials today |
| **Make and change a draft formula for a sample; have it approved by the customer's yes** | The same users. **This is a change**: today only an admin can |
| Approve a formula with no customer answer behind it, or retire one | Admin, as today |
| Print a card | Any user |
| Withdraw an approval, issue a new code, change the settings | Admin |
| Start a batch on hold | Admin, with a reason |

The floor login gets none of these except seeing the approval on its batch.

My Work gains: **Lab**, the list in 5.1; **Planner**, only bulk that is ready; **Manager**, bulk waiting for a shade and answers awaited more than 7 days. **Store** needs nothing new.

## 10. Data

All additive. Existing rows keep their meaning.

| Table | Holds |
|---|---|
| `dye_samples` | number, customer, dates, colour wanted, `shade_id`, `stated_fabric`, `item_id` (null = not known), grams, photo, `lot_id` when it is a cutting from bulk, `approval_id`, cancelled reason |
| `fabric_tests` | `sample_id` or `lot_id`, revision, the figures, `item_before`, `item_after`, tested by and date |
| `lab_dips` | `sample_id`, `approval_id` for a confirming dip, round, option, `formula_id`, `formula_snapshot`, grams, photo, swatch place, sent date, decision, reason, decided by and date |
| `colour_approvals` | number, customer, `shade_id`, main `item_id`, `formula_id`, secret code, approved on, renewed on, withdrawn on and why |
| `colour_approval_fabrics` | the fabrics covered, including the main one. Unique per organisation, shade and fabric |

New columns: `lot_receiving.approval_id`, `lot_receiving.fabric_check` with a reason; `formulas.shade_id`; on `receiving_settings`, approval rule, renewal months, whether the customer must renew.

- The unique index on `colour_approval_fabrics` stops two live approvals for one fabric and shade. A withdrawn approval gives up its rows, so `colour_approvals` must keep a copy of what it covered.
- `formula_trials` stays for formulas made outside a sample, and old trials are not converted. A formula that has lab dips shows those instead, and the approval rule reads whichever it has.
- Writes that touch several tables use `db.batch`, which runs as one transaction. They re-check their facts inside the statements where two people could act at once.
- A lot's fabric correction must change `inventory_lots` and its receipt movement together.
- Opening a card while signed out must return to it after sign-in. Today sign-in allows that only for connecting an AI client, so this address is added to that short list and nothing else is.

## 11. Build order

| Slice | Contents | Useful alone because |
|---|---|---|
| **1. Samples and tests** | Sample receiving, fabric test, correcting the fabric, Lab list | Samples stop living on paper |
| **2. Dips and approvals** | Rounds and options, lab weighing sheet, answers, colour approval, updates to orders and dye lots | One place for the customer's yes |
| **3. Bulk route** | Approval card and QR code, scan to receive, gate check, formula carried to planning, the Off/Warn/Hold setting | The store types less, and unapproved bulk is caught |
| **4. History and renewal** | Matches, bulk results, version from bulk, confirming dip | Pays off as records build up |

Slice 4 needs no new capture except the confirming dip: slices 1 to 3 save everything else it reads. It can wait without losing history.

**Not in this design:** charging for samples, a customer login to approve online, instrument colour readings, printed roll labels, scheduling the lab's day.

## 12. How we will know it works

1. A sample with an unknown fabric is received, tested and corrected, and the first description is still visible.
2. Two rejected rounds and one approved round keep three different sets of amounts.
3. One press on Approved updates the approval, the formula, the order colour and a waiting dye lot. A lab user who is not an admin can do it.
4. A body fabric approved without its rib leaves the order colour pending. Covering the rib approves it.
5. One card is used for three trucks against one order, and the kg still to come falls each time.
6. A card opened signed out, or by another organisation, shows nothing about the customer or colour.
7. Bulk with no approval is received, is held when the setting is Hold, and is released by the approval of its own cutting.
8. Fabric cannot be corrected on a lot once a dye lot has taken from it.
9. An approval past its limit asks for a confirming dip, and a match renews it.
10. With every setting left alone, today's receiving, planning and batches behave exactly as before.
11. At 10 g, an ingredient at 0.005% prints as 0.0005 g and 0.05 ml of a 1% solution, not zero.

## 13. To confirm with people in the trade

Each has a default, so building can start. Items 1 to 3 change the most.

| # | Question | Default in this design |
|---|---|---|
| 1 | One shade per round, or options A, B, C? | Options allowed, one is enough |
| 2 | Does the lab re-check bulk before dyeing? | A quick look at the gate; lab only if it differs |
| 3 | Bulk arrives with no approved sample: hold it, or dye at the customer's risk? | Each dye house chooses Off, Warn or Hold |
| 4 | How old can an approval be before a new dip? | Blank (never) until set. We guess 6 months |
| 5 | Can the lab renew alone, or must the customer agree again? | Lab alone |
| 6 | Do customers send fabric, a colour reference, or both? | Both, or either |
| 7 | Does the formula change much from 10 g to bulk? | Assumed yes, so bulk additions feed the history |
| 8 | Is one approval used for body and rib? | Yes, if the lab says it covers both |
| 9 | Would customers really send a card with the driver? | Unknown. A card is never required |
| 10 | Are samples charged? | No |
