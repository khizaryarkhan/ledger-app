---
id: equipment-and-machines
title: Equipment, machine links, usage, downtime and machine utilisation
modules: [resources, manufacturing, accounting]
code: [lib/resources/machine.ts, lib/resources/machine-server.ts, lib/resources/machine-report.ts, lib/resources/machine-report-server.ts, lib/inventory/downtime.ts, lib/inventory/production-performance.ts, app/api/resources/[id], app/api/resources/machines, app/api/production/downtime]
---
# Equipment, machine links, usage, downtime and machine utilisation

## What this is
A shop-floor machine is already three records with three jobs: a bookable equipment resource (Resources), a work centre that production hours and cost rates are charged to (Manufacturing), and a fixed asset it depreciates as (Accounting). This feature links them instead of adding a fourth record, then READS usage from completed manufacturing orders, records stoppages and planned maintenance, and reports utilisation. It is for physical machines only; it never posts to the ledger.

## Vocabulary
- **Equipment** (`resources.type = equipment`): a bookable non-person. For equipment `daily_capacity` means SLOTS per day (jobs at once, default 1), NOT hours.
- **Work centre** (`work_centres`): a place production time and labour/overhead rates are charged to.
- **Fixed asset** (`fixed_assets`): the depreciating asset record.
- **Link**: `resources.work_centre_id` and `resources.fixed_asset_id`, both optional, each unique to one machine.
- **Run hours**: hours a machine was used, read from completed production runs.
- **Firm / estimated / not recorded**: how much to trust run hours (below).
- **Downtime**: a stoppage row in `production_downtime` against a work centre or manufacturing order, with a fixed reason code.
- **Planned maintenance window**: a downtime row with reason `maintenance` whose start is still in the future.
- **Available hours**: hours the machine could run, from dated contracted hours only.
- **Utilisation**: run hours divided by available hours, as a percentage.

## How it works
### 1. Creating and linking a machine
An admin adds equipment (Resources -> Equipment, `POST /api/resources`) and may link a work centre and a fixed asset (`PATCH /api/resources/[id]`, admin only).
- Only equipment can be linked. A request to link a person is REFUSED with an error, not silently dropped (`readMachineLinks`, `lib/resources/machine.ts`).
- Leaving a link field out of an edit leaves the link alone; sending empty clears it, so an edit form that does not mention links cannot unlink a machine.
- Each link must exist in THIS organisation, and a work centre or asset can belong to only one machine; the clash message names the machine that already has it (`checkMachineLinks`, `lib/resources/machine-server.ts`). Two simultaneous saves are decided by unique database indexes and reported as "just linked to another machine".
- The Work centre and Fixed asset pickers hide if the viewer lacks Manufacturing or Accounting.

### 2. Usage (hours the machine ran)
`GET /api/resources/[id]/usage?from&to` (default last 30 days, at most 366 days). For a machine linked to a work centre, usage is the sum, over completed manufacturing-order production runs produced in the window, of the hours each run booked to operations that ran at that work centre. Nothing is typed twice.
- Only runs with status `Completed`, attached to a manufacturing order, with a produced date inside the window count. A run with no date is never guessed into a window.
- A machine with no work centre returns `linked: false`. That means "nothing to derive from", which is different from "used for zero hours".
- Trust: each stored operation hour carries `entered`. `true` = a person typed it (firm). `false` = the completion defaulted it from the plan (estimated, i.e. the plan read back, not what the machine did). Missing = the run predates the flag (not recorded). The figure is called firm only if every hour is typed. Never present estimated or not-recorded hours as measured (`lib/resources/machine.ts`).

### 3. Downtime and planned maintenance
- Reading: `GET /api/resources/[id]/downtime?from` returns, for the machine's work centre, `upcoming` (windows that start in the future, soonest first, counted in no minutes), `happened` (started already, newest first, each with elapsed minutes), and planned versus unplanned minutes. Includes stoppages that started before the window but are still running (a machine stopped 40 days ago and never restarted is down now). Capped at 500 rows.
- Writing: Manufacturing's own routes (`POST /api/production/downtime`, requires the Manufacturing module and a role of Full Access or Admin, `canPostInventoryTxn`). Required: the work centre or the manufacturing order, one reason code, a start time; an end is optional (open = still down) and cannot be before the start. Notes up to 2000 characters. Planned maintenance is created by booking a start in the future with reason `maintenance`.
- Reason codes (fixed, never free text; `lib/inventory/production-performance.ts`): `breakdown`, `no_material`, `no_operator`, `quality`, `power`, `changeover` (planned), `maintenance` (planned), `other`. Only `changeover` and `maintenance` count as planned.
- A window still ahead is a booking, not downtime. Elapsed minutes for a stoppage with a known end in the future are clamped to now.
- Nothing stops a booked window overlapping an order's dates, and nobody is notified of an upcoming window.

### 4. Machine utilisation report
`GET /api/resources/machines/report?from&to` (default 30 days, at most 366), screen `/resources/machines`.
- Visible to people with the "team" capability (`planningAccess`: team, department or all scope, a project lead, or an admin) and the organisation must have Resources. The Machine Utilisation menu link also needs Manufacturing.
- One row per ACTIVE equipment that is linked to a work centre; unlinked machines are listed apart.
- Available hours come ONLY from dated working-hours rows (`resource_working_hours`, the "Available hours" panel on the equipment drawer), NEVER from `daily_capacity`. A day no dated row covers contributes zero. A percentage is stated only when dated hours cover EVERY day of the window; otherwise the screen says why (`no-hours-on-record`, `partly-on-record`, `no-available-hours`). Over 100 percent is shown, not capped. Public holidays count as no hours.
- Run hours in the percentage are marked estimated unless all are firm.
- Downtime per machine reuses the downtime split and a reason Pareto (minutes by reason); only stoppages that STARTED in the window are counted (one that began before and runs into it is not apportioned).
- **Cost block, admins only**: running cost = run hours x the work centre's own labour and overhead hourly rates (what production absorbs); depreciation = straight-line charge for the months the window touches (a month counts whole) plus net book value as at the window end. They are shown side by side and NEVER summed (summing would count the machine twice). A non-admin gets no `cost` key at all.

## Rules the system enforces
- Links are equipment-only; a work centre or fixed asset belongs to at most one machine; both must be in this organisation (`lib/resources/machine.ts`, `lib/resources/machine-server.ts`).
- Equipment edits (create, change, delete, links) are admin-only (`app/api/resources/[id]/route.ts`).
- Equipment capacity is slots per day; it is never read as hours (`lib/resources/machine-report.ts`).
- Utilisation is stated only with complete dated-hours coverage of the window (`lib/resources/machine-report.ts`).
- Only completed manufacturing-order runs with a produced date in the window count as usage (`lib/resources/machine-server.ts`).
- A booked future window adds no downtime minutes (`lib/resources/machine.ts`).
- Downtime reasons are fixed codes; recording needs the Manufacturing module and a non-rep operator role (`lib/inventory/downtime.ts`, `app/api/production/downtime/route.ts`).
- Labour cost, overhead rates and net book value are returned to organisation admins only (`lib/resources/machine-report-server.ts`, `app/api/resources/machines/report/route.ts`).
- No date range over 366 days (`app/api/resources/machines/report/route.ts`).
- A person cannot be deleted while they have a login or live assignments; equipment with live (non-cancelled) assignments cannot be deleted either (`app/api/resources/[id]/route.ts`).
- Equipment cannot take personal-details (`app/api/resources/[id]/personal-details/route.ts`).

## What it reads and writes
Writes: `resources` (links), `resource_working_hours`, `production_downtime`, `resource_assignments` (bookings of equipment). Reads: `production_runs` (`operation_hours`, `status`, `produced_date`), `mo_operations` (work centre per operation), `work_centres` (rates), `fixed_assets` and the depreciation schedule, `holiday_calendars`. See docs/bible/generated/schema.md.

## Screens and routes
Screens: `/resources/equipment` (drawer with links, usage panel, downtime panel, available hours), `/resources/machines` (report), `/resources/board` (booking equipment). Routes: `/api/resources`, `/api/resources/[id]`, `/api/resources/[id]/usage`, `/api/resources/[id]/downtime`, `/api/resources/[id]/working-hours`, `/api/resources/machines/report`, `/api/production/downtime`, `/api/resources/assignments`.

## Ask the user when...
- Several machines or work centres match a name: ask which one before linking or booking.
- The user wants downtime recorded: ask for the machine, reason (one of the fixed codes), start, and whether it has ended. Do not infer an end time.
- The user asks "how busy was machine X" and the report says "not stated": explain that dated available hours are missing or partial; ask whether they want to add working hours, do not substitute a guess.
- The user wants a cost or depreciation figure: only an admin gets it; if the user is not an admin say so.
- A machine reads "estimated" hours: say the figure is the plan read back, and ask whether the operators entered actual hours at completion.

## Never do / the system refuses
- Never link a person to a work centre or fixed asset (refused).
- Never present estimated hours as measured, or a percentage the report refuses to state.
- Never add running cost and depreciation together.
- Never post machine cost to the ledger from here; production completion already absorbs the work centre's rates, so posting it again would double count.
- Never create downtime reasons outside the fixed list.

## Known gaps, not built
- No OEE: no quality or performance factor, only availability-style utilisation.
- No export, per-machine drill-down or reminder when a maintenance window approaches.
- Utilisation needs dated working hours; there is no automatic first row from `daily_capacity`.
- The Production performance report still counts a booked future window in its reason counts (minutes zero) (per CLAUDE.md, not re-verified in this pass).
- `GET /api/resources/[id]/usage` and `/downtime` need only the Resources module, not the team capability.
- Not verified here: that real organisations have linked machines (the report was only run against a development database with none, per CLAUDE.md), and browser behaviour.

## Discrepancies
- CLAUDE.md says downtime writes reuse existing production routes with their "existing permission"; the code (`canPostInventoryTxn`) is Full Access or Admin only, so a Collector or Timesheet-only login cannot record downtime.
- CLAUDE.md describes Machine Utilisation access as the "team" capability; the code also requires the Resources module for the organisation, and the menu link additionally needs Manufacturing (`lib/resources/nav.ts`), but the API itself checks only Resources and the team capability, not Manufacturing (`app/api/resources/machines/report/route.ts`).
