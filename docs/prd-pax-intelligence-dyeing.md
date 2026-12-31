# PAX Intelligence for the Dyeing Suite

Status: **all three phases are built:** answers and reports, changes a person confirms, and reports by email with alerts. 31 December 2026.

| Still needed from the business | Why |
|---|---|
| Name of the business owner | Signs off each phase |
| Names of the pilot users | Their real questions become the test set |
| At least 50 real questions from them | Today's 89 were written by us from the brief and the screens |

## 1. How it works

```
 Person types a question
        │
        ▼
 ORCHESTRATOR  (the PAX conversation)
   splits the question by subject, picks agents, asks back if the meaning is unclear
        │  ask_dyeing_agents { tasks: [{agent, question}], complete }
        ├──────────────┬──────────────┐        up to 4 at the same time
        ▼              ▼              ▼
   Production       Quality      … seven in all         each: own instructions, own data, one tool: report
        │              │              │
        ▼              ▼              ▼
 REPORT ENGINE  (ordinary code, no AI)
   1. may this person open the screen this comes from?   no → refused, in words
   2. read the records of this organisation only
   3. filter, group, add, divide, compare
        │                                   │
        ▼                                   ▼
 The report goes straight to the screen    The finished figures go to the agent, which writes 2-4 sentences
                                            │
                                            ▼
                                FIGURE CHECK: a sentence with a number that is not in
                                the report is rewritten once, then taken out
```

- **One subject, one agent.** Its answer goes straight to the person. This is what makes simple questions fast.
- **Several subjects.** Agents run side by side; the orchestrator joins their answers. If one fails, the rest still answers and the gap is named.
- **Something outside the dye house as well** (invoices, payments): the orchestrator says the tasks are not complete and carries on with the existing PAX tools.
- **Follow-ups** ("now by machine", "make it a trend"): the last three report requests go with the question, so the same report is changed.
- **The model never adds, divides or ranks.** Totals, percentages, "highest" and "lowest" are all worked out in code.

## 2. The agents

Every agent acts with the signed-in person's own access. There is no agent account and no wider power.

| Agent | Responsible for | Reads | Who can use it |
|---|---|---|---|
| **Production** | Output, loss, run hours, stoppages, work in progress, late jobs and what would save them | Finished batches, stoppages, Job Board, Dates at Risk | Whoever can open those screens; Dates at Risk is for planners and managers |
| **Dyes & Chemicals** | Stock, expiry, reorder, standard against actual | Stock, reorder, chemicals issued to batches, formulas as used | Whoever can open those screens |
| **Quality** | Re-dyeing and its causes and cost, right first time, checks, returned goods | Batches, re-dye links, checks, rework | Whoever can open Batch Reports |
| **Planning & Scheduling** | What is planned, how full the machines are, what to dye first, what a batch still misses | Batch Schedule, Dates at Risk, On-time Delivery | Whoever can open those screens |
| **Lab & Recipe** | Samples, lab dips and answers, colour approvals, what is in a formula | Samples, lab dips, Colour Approvals, Formulas | Whoever can open those screens |
| **Costing** | Cost by batch, dye lot, PO; over standard; margin | Chemicals used, running cost, delivery invoices | Admins, people not held to one job, and Accounts. **Margin: administrators only**, as on its screen |
| **Dispatch** | Goods ready or held back, deliveries, on time, progress of orders | Customer Deliveries, On-time Delivery, Customer Orders | Dispatch and Accounts; on time also the planner; orders everyone |

For each live agent: **input** is a plain question with period, filters and split; **output** is one to three reports plus a short text; **tool** is `report`, limited to its own datasets; **actions** are none: agents only read. Changes are prepared by one separate tool (section 6).

## 3. Data and integration

Twenty-four datasets, defined once in `lib/pax/dyeing/catalog.ts` and `catalog-more.ts`. Each names the screen it must agree with. The figures come from the same functions the screens use, so they cannot drift.

| Dataset | Agrees with | Split or filter by |
|---|---|---|
| Finished batches | Batch Reports | machine, shade, colour, depth, customer, order/PO, dye lot, operator, formula, day/week/month |
| Machine stoppages | Batch Schedule stoppages | machine, reason, planned or not, time |
| Work in progress | Job Board | stage, customer, shade, machine, order, dye lot |
| Dates at risk | Dates at Risk | status, customer, shade, due date |
| Dye and chemical use | Ingredients on each batch | item, PO, batch, machine, shade, time |
| Dye and chemical stock | Stock Status | item, level, category |
| What to reorder | Reorder | item, supplier, urgency |
| Re-dyeing | Batch Reports | as finished batches, plus cause |
| Right first time | Batch Reports | as finished batches, plus cause of the miss |
| Inspection results | Checks on each batch | check, result, machine, shade, customer, operator |
| Rework of returned goods | Batch Reports | as finished batches, plus whose fault |
| The dyeing plan | Batch Schedule | machine, state, customer, shade, order, dye lot, planned day |
| Machine load | Batch Schedule | machine, day, week (the next 7 days unless dates are given) |
| Open samples | Samples | stage, customer, shade, fabric, past its date |
| Lab dip answers | Samples | customer, shade, answer, reason, round, time |
| Colour approvals | Colour Approvals | customer, shade, fabric, formula, in force or withdrawn |
| Formulas · What is in a formula | Formulas | status, customer, shade · dye or chemical, step |
| Cost of batches | Cost on each batch | as finished batches, plus kind |
| Margin by customer | Margin | customer |
| Goods ready to go | New delivery | state, customer, shade, order, dye lot, lot, batch |
| Deliveries | Customer Deliveries | customer, invoiced, time |
| On-time delivery | On-time Delivery | customer, shade, result, week/month |
| Customer orders | Customer Orders | order, customer, shade, state |

**Stored:** the words of the conversation, the report *requests*, saved reports feedback (`pax_feedback`, migration 0198), when to send a saved report, and each person's alerts with the problems they were already told of (`pax_alerts`, migration 0199). **Never stored:** the figures. Reopening a conversation or a saved report works them out again, with the access the person has that day.

**APIs** (all need sign-in; organisation always from the session):

| Route | Use |
|---|---|
| `POST /api/pax-console/chat` | The conversation |
| `POST /api/pax-console/dyeing` | One report: read again, drill down, reopen |
| `POST /api/pax-console/dyeing/prepare` | Works out a change from names. Writes nothing |
| `POST /api/pax-console/actions/[id]` | The person presses Apply or Reject |
| `GET /api/pax-console/reports/[id]/run` | Refresh a saved report |
| `POST /api/pax-console/feedback` | "Was this right?" |
| `PUT`, `DELETE /api/pax-console/reports/[id]/schedule` | Email me this report then; stop |
| `GET`, `PUT`, `DELETE /api/pax-console/alerts` | My alerts |
| `GET /api/pax-console/usage` | Use and cost by person (admins) |

## 4. Formulas

| Figure | Formula |
|---|---|
| Loss % | (weight in − weight out) ÷ weight in |
| Out per hour | finished weight of timed batches ÷ their run hours |
| Fill % | average of weight in ÷ the machine's largest batch |
| Re-dye % | re-dyed batches ÷ first-time batches finished in the same period |
| Right first time % | right ÷ (right + missed). Missed = dyed again later or ever failed a check. On hold = not judged |
| Cost of re-dyeing | dyes and chemicals at lot cost + machine running cost, of the re-dyed batches |
| Variance | actual issued − standard in the formula |
| Variance % | variance ÷ standard. Up to 10 % is marked small, above that large; none is rounded to zero |
| Below minimum by | minimum − on hand |
| Available (reorder) | on hand + on order − committed |
| Used % (machine) | booked hours, clean-down included ÷ (working hours − stoppages) |
| Approved % (lab dips) | approved ÷ (approved + to adjust + rejected). An option left aside is not counted |
| Cost per kg out | (dyes and chemicals + running cost) ÷ finished weight of the batches that have a cost |
| Over standard | dyes and chemicals: actual cost − the formula's quantities at the prices really paid. No figure where a chemical of the formula was not used, because it has no price there |
| Margin | invoiced − credits for loss − cost of the part invoiced |
| On time % | on time ÷ (on time + late + overdue) |

A share is always worked out over the whole group, never as an average of shares. Kilograms and litres are never added. A cost that is not on record shows as "–", and the report says how many batches it is missing from.

**Words:** *lot* = goods received from a customer. *Dye lot* = goods dyed together to one shade. *Batch* = one run on one machine. *Shade* = the customer's named colour. *PO* = the customer's order number. *Re-dye* = a batch dyed again inside the dye house. *Rework* = goods a customer sent back.

## 5. Screens

```
┌ Ask PAX ─────────────────────────────  Chat | Saved reports | Your model | Admin controls ┐
│ New chat      │                     Show this month's re-dyeing by shade and machine      │
│ Re-dyeing…    │ ┌ Re-dyeing by shade and machine      [table][bars] [Read again][Export][Save] ┐
│ Late jobs…    │ │ 1 Jan to 20 Jan · filters · Data as of 20 Jan, 10:42 · Quality agent      │
│               │ │ Midnight Navy  ███████████  421.5                                         │
│               │ │ Fiery Red      ███████      298        click a bar → the batches behind it │
│               │ └───────────────────────────────────────────────────────────────────────────┘
│               │ Two to four sentences about the figures.                                  │
│               │ Was this right?  👍 👎                                                     │
│               │ [ Ask about batches, shades, dyes, late jobs or your books            ➤ ] │
└───────────────┴───────────────────────────────────────────────────────────────────────────┘
```

Every report shows its period, its filters, when the data was read, how many records are behind it and which agent made it. Views: table, bars, trend, shares, key figures; standard and actual are drawn side by side.

## 6. Controls

| Rule | How it is kept |
|---|---|
| Nobody sees more than on the screens | The report engine asks the same access table as the screens (`lib/dyeing/job-duties.ts`), on the server |
| Money only for those who may see it | Costs are left out of the report before the model or browser receives it, and the report says so |
| Agents only read | They have no tool that writes. The older PAX "propose a change" tool refuses every dye house address in code |
| Changes are on a list | Five, each tied to one route (`lib/pax/dyeing/changes.ts`). The model gives names; our code finds the records and writes the request and the words on the card. Two that fit are asked about, never guessed |
| Nothing runs by itself | A card shows the change; it runs only on Apply, within 30 minutes, once, through the same route as the button on the screen, as that person |
| A stale card does no harm | A batch moved since is not moved again; a rescue is worked out afresh; the same order is not made twice in a day |
| Figures are traceable | Each row opens the records behind it, each with a link; the figure check removes any number with no source |
| Text in records is not an instruction | Agents are told so and have nothing to misuse; a planted instruction is in the test set |
| Audit trail | Every agent question and report is logged with person, time, agent and dataset (not the figures). A prepared change is logged with the question that led to it, and again when applied or rejected |
| Cost | Measured per answer; Admin controls shows it by person for 30 days |
| Model choice | The built-in model, or a person's own; admins choose which providers are allowed |

**Giving it to people held to one job:** they do not have PAX until an admin adds PAX to that role in Settings > Roles.

## 7. Phases

### Phase 1: answers and reports (built)

| Must be true | Result |
|---|---|
| The three questions in the brief are answered | Yes |
| 50+ questions, at least 90 % right without rephrasing | 55 of 55 in the last run; 35 of 36 when the hardest nine were asked four times each. **Invented plant, questions written by us** |
| Figures match the screens | Compared by script, 0 different: MSQ 24 figures; a test plant with re-dyes 35 |
| Simple question within 10 s, complex within 60 s | Half within 4 s, nine in ten within 6 s, slowest 21 s |
| No access outside a role | Checked for every job by unit test, and through the live screen as a Quality user |
| Pilot users rely on it weekly | Not started: needs the pilot |

### Phase 2: the other four agents, and changes a person confirms (built)

| Say | What is prepared | Who may |
|---|---|---|
| "Move PB-17 to Jet 3 tomorrow" | The move, with where the batch is now | Planner, managers |
| "Save DL-202" | The move Dates at Risk has already played out for that job | Planner, managers |
| "Plan DL-205 on Jet 3" | Its batches: split by the machine's largest batch, whole rolls, first free days, the approved formula | Planner, managers |
| "PB-15 passed the shade check, dE 0.6" | The check | Quality, managers |
| "Order what we need" | One purchase order per supplier from Reorder, in the supplier's packs and prices | Buyer, admins |

"Managers" here means anyone not held to one job, except that ordering then needs an admin, as on the screen. Not possible from here, and said so: starting or finishing a batch, lab dips, formulas, orders, deliveries, invoices, anything that deletes, and settings.

| Must be true | Result |
|---|---|
| The change equals the same step done by hand | It is the same route and function. Checked on the test database: each of the five prepared, applied and read back |
| A person without that duty is refused | Checked for all twelve jobs and all five changes |
| A double click applies it once | The card is claimed once; a second move, rescue or order is refused as well |
| Every change is in the audit trail with its question | Yes |
| Questions answered right | 89 of 89, then 88 of 89 on the final code (that one answered rightly from another report). Half within 4 s, nine in ten within 10 s, slowest 60 s. **Invented plant, questions written by us** |

### Phase 3: reports by email, and alerts (built)

**A saved report by email.** Any saved report, on chosen days of the week or one day of the month (1 to 28), at an hour from 5:00 to 20:00 where the person is. Set under Saved reports, or asked for in the chat ("Send me re-dyeing by shade every Monday at 8"). "This week" and "this month" move with the calendar.

**Alerts.** Under Alerts, or asked for in the chat ("Tell me when a dye goes more than 10 % over standard").

| Alert | Told when | Who may have it |
|---|---|---|
| A job will miss its date | Dates at Risk shows it will be late: why, and what would save it | Planner, managers |
| Right first time falls too low | This month so far is below the figure they set (90 % to begin with), once 5 batches can be judged | Quality, managers |
| Too much of a dye or chemical is used | An item is over standard this month by more than the figure they set (10 % to begin with) | Everyone in the dye house |
| A dye or chemical will run out | The planned batches, in order of day, need more than there is in stock | Everyone in the dye house |

- **Only to themselves**, at the email they sign in with. There is no way to send one to somebody else.
- **No AI has a part in it.** The figures are the report engine's and the words are ours.
- **Access is checked at the moment of sending.** Taken away, it stops, and the reason stands beside the report or alert.
- **Told once.** A problem is told when it starts and not again while it lasts. One that comes and goes is the same problem until it has been gone for a whole day. Problems of one hour go in one email, between 6:00 and 21:00.
- **Sent once.** Each message is worked out, then claimed, then sent. If the mail server fails it is put back and tried again: a report for up to 4 hours, an alert every hour.

| Must be true | Result |
|---|---|
| Arrives once, at the right local time | Checked on the test database, two runs at the same moment included |
| Stops as soon as access is taken away | Checked: role changed, login switched off, module switched off |
| No alert repeats within a day | Checked hour by hour, also for a problem that comes and goes |

### Sample questions for the pilot

"Which lots are at risk this week, and why?" · "Is anything held up?" · "Output and loss by machine last month" · "How long was Winch 1 stopped, and why?" · "Right first time by month this year, as a trend" · "Why are we re-dyeing?" · "Compare standard and actual for PO 771" · "Which dye do we use more of than planned?" · "What must we order?" · "Any expired chemicals?" Then: "now by operator", "only navy", "as a trend".

## 8. Running it

- **Stack:** Next.js 14 and TypeScript on Vercel; Neon Postgres; Drizzle. Models are reached through one OpenAI-style client; the built-in one is on Fireworks and needs `PAX_DEFAULT_API_KEY` in Vercel.
- **Switch on:** the organisation needs PAX Intelligence and Dyeing in its modules (admin portal).
- **Test the answers:** `npx tsx scripts/pax-dyeing-eval.ts` (about a minute, a few cents, no real data). Add every question that goes wrong in the pilot to `lib/pax/eval/dyeing.ts`.
- **Compare with the screens:** `npx tsx scripts/pax-dyeing-parity.ts "<organisation>"` (reads only).
- **Roll back:** switch PAX Intelligence off for the organisation; it takes effect on the next page load and nothing else depends on it. Or revert the commit: migration 0198 only adds a table and can stay.

## 9. Known limits

- A period of two years at most; a list shows 50 records and says how many more there are.
- "Re-dye %" counts re-dyes finished in the period, right first time follows each batch forward. They answer different questions and will not add to 100.
- Dates of batches are read in UTC, as on Batch Reports.
- There is no price list for a standard cost: standard means the formula's quantities at the prices really paid.
- PAX orders only from suppliers paid in the currency of the books, and only what has a price on record. The rest is named and left to Reorder.
- A dye lot whose rolls cannot be shared out within the machine's largest batch is planned on its own page.
- Deliveries, invoices and lab dips cannot be prepared yet.
- "Will run out" counts what is in stock, not what is on order; the email says to check that.
- An item used without being in any formula has no standard, so no alert is given for it.
- Emails come from the system mailbox. If its settings are wrong, reports and alerts say they could not be sent.
