---
id: resources-and-timesheets
title: Resources, bookings, timesheets, approval and resource reports
modules: [resources]
code: [lib/resources/, lib/payroll/, inngest/functions/variance.ts, app/api/resources/]
---
# Resources, bookings, timesheets, approval and resource reports

## What this is
The Resources module records who (a person) or what (a piece of equipment) can be booked, plans their time against Projects, Manufacturing Orders and Job Work Orders, collects the hours people actually worked on a weekly timesheet, routes those hours for approval, and reports on plan versus actual. Approved hours can then be costed and posted to the ledger as labour expense, in batches, by an admin. Nothing here moves stock or customer money. The module is opt-in per organisation (module key `resources`); every route in this chapter is refused if the organisation does not have it (`lib/modules.ts`, `lib/api.ts`).

## Vocabulary
- **Resource** (`resources`): a bookable row, `type` = `person` or `equipment`. Every member of the organisation is also one person resource (see chapter 61). Equipment is chapter 62.
- **Assignable / booking target**: exactly three kinds, `project`, `manufacturing_order`, `job_work_order` (`lib/resources/assignable.ts`). Polymorphic id, no foreign key.
- **Assignment** (`resource_assignments`): a PLAN. One resource booked on one target over a date range (`end_date` empty = open-ended) at an allocation percent of their capacity. Status `scheduled | active | completed | cancelled`; a new booking is created as `scheduled`.
- **Time entry** (`time_entries`): ACTUAL hours, one row per person, booking and day. Status `draft | submitted | approved | rejected | posted`.
- **Timesheet type** (`timesheet_types`): the organisation's own vocabulary for what time is logged as ("Work", "Sick", "Holiday"...). Fields: `category` (`work | leave | internal`), `billable`, `requires_assignable` (a project/order must be picked), `is_public_holiday`, `expense_account_id` (the account labour cost posts to), `status` (`active | inactive`). An inactive type cannot be used for new time.
- **Line** (weekly grid): one booking (type + target) in ONE status. Not a stored object; it is entries grouped by booking and status.
- **Return**: an approver sending time back with a reason. It opens a conversation thread (`timesheet_returns`).
- **Designation** (`resource_designations`): a named level (self/team/department/all) that decides whose time and reports a person sees. See chapter 61.
- **Project lead** (`projects.lead_resource_id`): the person who owns approval of time booked to that project.
- **Contracted hours** (`resource_working_hours`): dated rows saying how many hours a day, on which weekdays, a person works from a date.
- **Capacity**: hours a person could work in a window = contracted hours per working day, minus public holidays.
- **Enquiry** (`hours_variance_enquiries`): a question asking why a month's hours exceed the plan.

## How it works
### 1. Setting people up
An admin adds a person or equipment (`POST /api/resources`). Members who have a login already have a person record (chapter 61). A person has: daily capacity (hours per day, 0 to 24), working days (ISO weekdays 1 to 7, empty = Monday to Friday), optional holiday calendar (empty = the organisation default), a cost rate per hour, a line manager (`manager_id`), a designation, a department. Changing the manager is refused if it would create a loop (`wouldCreateCycle`, `lib/resources/access.ts`). A person with any logged time or leave history can never be deleted, only set to inactive; a person who still has a login or a live (non-cancelled) assignment cannot be deleted either (`app/api/resources/[id]/route.ts`).

### 2. Planning (bookings)
A booking is created on the Resource Planning board (`POST /api/resources/assignments`). Required: resource, target type, target id, valid start date, optional end date not before start, allocation percent. The target must exist in this organisation. Over-allocation is NOT blocked at save: it is computed when reading (the highest total allocation on any single day, so two bookings that never share a day are not double counted) (`lib/resources/assignable.ts`, `app/api/resources/assignments/route.ts`).
Planned hours of a booking inside a window = allocation percent x the person's capacity over the overlap of the booking and the window; cancelled bookings plan nothing (`plannedHours`, `lib/resources/reports.ts`).

### 3. Logging time (the weekly timesheet)
A person logs hours on the grid for their own person record. Each cell is one `time_entries` row created as `draft`.
- Hours: a number from 0.01 to 24, rounded to 2 decimals; a day may hold at most 24 hours across all of that person's entries (`lib/resources/time-entry-rules.ts`).
- The date must be a real calendar date.
- The type must exist, be active, and if it requires a target, a real project / MO / job work order of this organisation must be named (`resolveBooking`, `lib/resources/time-entries-server.ts`).
- The person must be active.
- Only `draft` and `rejected` entries can be edited or deleted.
- Week starts Monday.

### 4. Lines, and why a line "splits"
A week's entries are grouped by booking AND status into lines (`buildLines`, `lib/resources/timesheet-lines.ts`). If a person submits Monday to Friday and the approver approves Monday to Wednesday and returns Thursday to Friday, the grid shows an Approved line and a Rejected line for the same booking. Order within a booking: new, draft, rejected, submitted, approved, posted. Only a draft (or new) line takes hours on an empty day; a rejected line's existing cells stay correctable.

Bulk actions on ticked lines (`POST /api/resources/me/timesheet-lines`, `lib/resources/timesheet-lines-server.ts`), always on the caller's OWN entries (the person's resource id is inside every WHERE clause):
- **submit**: draft and rejected become submitted (clears the old rejection reason). An optional note (255 characters) is stored on each submitted entry's description.
- **recall**: submitted goes back to draft. An approved entry is never recalled.
- **delete**: draft and rejected only.
- Anything in the selection that does not fit is counted as "skipped", never acted on. At most 500 entries at a time.
`submit-week` submits all of the caller's draft and rejected entries in a Monday-to-Sunday week.

**Copy Week** (`POST /api/resources/me/copy-week`): copies from 1 to 4 weeks back, as drafts, on the same weekday and hours, through the normal create path (every normal rule still applies). Leave lines, inactive types and returned (rejected) lines are never copied. A day that already holds time on the same booking this week is skipped, so copying twice does not double a week.

### 5. Approval, and who approves
One function decides every approve and reject, for both admin and self-service routes (`decideEntry` -> `canApproveEntry`, `lib/resources/access.ts`). Only a `submitted` entry can be decided; a second decision is refused as already decided. In order:
1. An organisation admin may always approve or reject.
2. Otherwise nobody approves their own time.
3. A designation or custom-role scope of `all` may approve anyone's.
4. Time booked to a PROJECT THAT HAS AN ACTIVE LEAD is decided by that lead and only that lead (a line manager does not approve it). Being named lead is itself the grant, whatever the lead's designation says.
5. Everything else (no project, a project with no lead, or a lead who is inactive, a Manufacturing Order, a Job Work Order) is decided by the line-manager chain: the approver must be above the person, directly or indirectly, and must hold `team` or `department` scope.
A `department` scope widens what someone SEES, never what they may APPROVE: a department-wide viewer approves only their own reporting chain.

The approval queue is oldest-date first and contains submitted entries the caller may decide: people they can see OR anything booked to a project they lead, filtered through the same rule (`approvalQueue`, `approvalCount`). The count and the queue use one function so they cannot disagree. Each queue row shows planned versus actual for that person, booking and WEEK (rejected time is not counted as actual).
- Approve stamps approver and time. If the type is leave AND a leave policy exists for that type, a negative `leave_balance_entries` usage row is appended (the balance is a sum of entries, never a stored figure) (`lib/payroll/leave-balance.ts`).
- Reject REQUIRES a reason (trimmed, at most 1000 characters). It opens a return thread and notifies the person (chapter 61).
- Bulk decide (`POST /api/resources/me/approvals`, at most the route's bulk limit) gives each id its own outcome.

### 6. Returns (the conversation)
A rejection opens a `timesheet_returns` row with the reason. The person sees it above their grid, may acknowledge it and reply (reply at most 2000 characters, not empty). Acknowledging twice is not an error. A reply goes back to whoever returned the time as a notification and shows on the approver's queue page. The person can only ever touch their OWN returns (`lib/resources/approval-server.ts`). `time_entries.rejected_reason` keeps the latest reason for the grid; the thread table keeps the history.

### 7. Posting to the ledger (admin only)
`POST /api/resources/timesheets/post` (admin only) posts APPROVED entries for a period as one `Payroll` journal entry: debit each timesheet type's expense account (grouped by account and by project/order, never one line per person), credit a Payroll Clearing system account (`lib/payroll/timesheet-posting.ts`, `lib/payroll/timesheet-costing.ts`). Cost = hours x the resource's cost rate.
- Refused if any approved entry in the period belongs to a person with NO cost rate ("set a cost rate on every resource in this period before posting").
- Refused if the total is zero, or if the period (same start and end) was already posted (claim by a unique row on organisation + period, so two simultaneous posts cannot both win; a failed post releases the claim).
- If the organisation's approval threshold for `timesheet_batch` requires approval, the period is staged for approval instead and posts on approval; only one pending approval per period. On approval the total is re-checked against what the approver saw and refused if more time was approved since.
- After posting, the entries become `posted` (only those still approved).
- A preview (`GET /api/resources/timesheets/preview-post`) shows exactly what would post. Pay periods (weekly, biweekly, semi-monthly, monthly) only suggest a default range, the admin can override (`lib/payroll/pay-periods.ts`, `payroll-settings`).

### 8. Contracted hours that know when they applied
`resources.daily_capacity` and `working_days` are current values; changing them would rewrite history. Dated rows in `resource_working_hours` (`effective_from`, optional `effective_to`) say what applied when; the resource columns remain the FALLBACK for any day no dated row covers (`lib/resources/working-hours.ts`).
- If two dated rows cover one day, the HIGHEST hours-per-day wins, they are never added.
- Capacity is computed day by day (so a change from four to five days mid-window is exact). A public holiday or a non-working day contributes zero.
- A dated row with no working days of its own inherits the person's own pattern, then Monday to Friday.
- Admins add or delete a row; there is no edit, because editing a past span restates history.
- Reports mark a capacity figure "estimated" when it rests on the fallback column instead of a dated row.

### 9. Reports
All report figures use the same capacity and planned-hours functions, so they agree.
- **My report / My dashboard** (`/api/resources/me/report`, `/me/dashboard`): the caller's own planned versus logged hours, week statuses, leave balance, items needing attention. A week with nothing logged is "missing", never approved.
- **Team reports** (project report and employee report, `/api/resources/me/reports/*`): need `canOpenTeamReports` (see chapter 61), limited to people the caller may see. Actual = approved + posted hours; pending = submitted; draft = draft + rejected. Cost columns appear only for organisation admins and only where a rate exists.
- **Utilization** (`/api/resources/utilization`): per PERSON (equipment excluded, because equipment capacity is slots not hours), only people the caller may see. Capacity vs planned vs actual (approved + posted only), billable hours (billable work types), leave hours reduce capacity (capped per day at that day's capacity).
- **Timesheet compliance** (`/api/resources/compliance`, `lib/resources/compliance.ts`): per person and finished week. NOT SUBMITTED = hours handed in (submitted, approved, posted) fall short of the person's own contracted capacity for that week (reports the shortfall in hours). NOT APPROVED = something was handed in and nobody decided it (the approver's failure, counted apart; a week can be both). Draft and rejected are not "handed in". Only finished weeks (Sunday on or before the end date) are assessed; 1 to 26 weeks, default 6. A person who has logged nothing but public holidays for 8 weeks is listed as dormant and not chased; nobody is chased for a week before their first ever logged day.
- **Hours over plan** (`lib/resources/variance*.ts`, `/resources/enquiries`): see below.
- **Resource cost** (`/api/resources/cost-report`): hours x cost rate by project/order, person, or month. Counted statuses are approved, posted, and pending (draft + submitted); rejected costs nothing. Hours with no rate are flagged "unrated" and are never costed as zero silently. Organisation admins only, every grouping (cost divided by hours is a person's pay rate).

### 10. Hours over plan (enquiries)
A nightly job (`inngest/functions/variance.ts`, cron 05:00 UTC, only organisations with the `resources` module and an active subscription) assesses LAST calendar month and escalates old enquiries.
- A month is assessed only after it has ended. Per person, it waits until that person has no `draft` or `submitted` time in the month ("settled"); on day 10 of the following month it assesses regardless (`FALLBACK_DAY`).
- Actual = approved + posted hours on a real booking. Planned = capacity-aware planned hours of non-cancelled assignments.
- An enquiry opens only for OVER plan (actual greater than planned by more than 0.5 hour) or `unplanned` (actual above 0.5 hour with no plan). UNDER plan and plans nobody worked against never open one.
- One enquiry per (organisation, person, booking, month), enforced by a unique index; re-running opens nothing twice.
- Answerer = the project's lead if any, else the person's line manager, else nobody (counted as "without owner").
- Status `open -> answered -> closed`. Answering and closing are separate actions: an answer is the explanation, closing is accepting it. Only the assigned person or an organisation admin may answer or close (`PATCH /api/resources/enquiries/[id]`).
- An enquiry open for 14 days is stamped escalated (visible, amber; no extra notification).
- Visibility: enquiries about people the caller may see, OR assigned to the caller.

## Rules the system enforces
- Hours must be 0.01 to 24 per entry and at most 24 per person per day (`lib/resources/time-entry-rules.ts`).
- Only draft or rejected time can be edited, deleted or submitted; only submitted time can be approved, rejected or recalled (`lib/resources/time-entry-rules.ts`).
- Rejection needs a reason (`lib/resources/time-entry-rules.ts`).
- A person may log time only for themselves; an organisation admin may log or edit draft/rejected time for anyone (`canEnterTimeFor`, `lib/resources/access.ts`).
- A member whose login is not linked to a person record (level `none`) sees no entries, logs nothing and approves nothing (`lib/resources/access.ts`).
- Nobody approves their own time except an organisation admin (`lib/resources/access.ts`).
- Project time is approved by that project's active lead; an inactive lead is ignored and the line manager decides (`lib/resources/approval-server.ts`).
- Weekly-grid bulk actions never touch another person's entries (`lib/resources/timesheet-lines-server.ts`).
- Posting needs an admin, refuses unrated people, refuses a period already posted (`app/api/resources/timesheets/post/route.ts`, `lib/payroll/timesheet-posting.ts`).
- Leave usage is recorded only when approved and only for a leave type that has a leave policy (`lib/resources/time-entries-server.ts`).
- Labour cost and cost rates are visible to organisation admins only (`lib/resources/people-rules.ts`, `app/api/resources/cost-report/route.ts`).
- The planning board and any booking need the "team" capability and, for a person, that person must be visible to the caller; equipment is bookable by anyone who may plan (`lib/resources/planning-access.ts`).
- Dates are plain YYYY-MM-DD strings compared as strings (`lib/resources/time-entry-rules.ts`).
- A booking's end date cannot precede its start (`app/api/resources/assignments/route.ts`).

## What it reads and writes
Writes: `time_entries`, `timesheet_returns`, `resource_assignments`, `resources`, `resource_working_hours`, `resource_designations`, `timesheet_types`, `leave_policies`, `leave_balance_entries`, `holiday_calendars` and `public_holidays`, `hours_variance_enquiries`, `timesheet_batches` (posting), `journal_entries`/`journal_lines` (posting only, source type `Payroll`), `notifications`. Reads also: `projects` (lead), `manufacturing_orders`, `job_work_orders`, `work_centres`, `organisations` (payroll settings). Columns: see docs/bible/generated/schema.md.

## Screens and routes
Screens (`docs/bible/generated/pages.md`): `/resources/my-dashboard`, `/resources/my-time`, `/resources/approvals`, `/resources/enquiries`, `/resources/board`, `/resources/timesheets` (post), `/resources/my-reports`, `/resources/compliance`, `/resources/utilization`, `/resources/reports`, `/resources/cost`, `/resources/people`, `/resources/designations`, `/resources/timesheet-types`, `/resources/leave-balances`, `/resources/holiday-calendars`, `/resources/payroll-settings`. The employee portal repeats the self-service ones under `/my-time/*`.
Routes (`docs/bible/generated/routes.md`): `/api/resources/me/**` (self-service, the only routes an employee-role login may call), `/api/resources/time-entries/**` (admin and manager route, same rules), `/api/resources/assignments`, `/api/resources/utilization`, `/api/resources/compliance`, `/api/resources/enquiries`, `/api/resources/cost-report`, `/api/resources/timesheets/{preview-post,post,suggested-period}`, `/api/resources/[id]/working-hours`, `/api/resources/leave-balance`.

## Ask the user when...
- Hours are to be logged but the user did not say which type or which project / order. Never guess a booking.
- A person's name matches more than one record, or the user is logging for someone else. Only the person themselves (or an admin) may.
- The user asks to approve or return time: confirm the person, the dates and, for a return, the reason text. A return is visible to that person and notifies them.
- The user says "post timesheets": confirm the period; it is a ledger posting that cannot be repeated for the same period.
- A figure depends on capacity and the report says "estimated": tell the user it rests on a default, not dated contracted hours.
- Someone asks "why is X not chased / not in the report": check whether they are dormant, have no linked person, or started later.

## Never do / the system refuses
- Never submit, approve, reject or post on someone's behalf without that exact request; these change what colleagues see and what the ledger holds.
- Never edit or delete submitted, approved or posted time (refused; use recall for submitted, a return for approved is not possible).
- Never delete a person with history; set inactive.
- Never expose cost rates, labour cost or pay-derived figures to non-admins.
- Never invent a project, order or timesheet type id; they must exist in this organisation.
- Nothing in this module posts stock or customer/supplier money; only timesheet posting writes the ledger, and only as an admin.

## Known gaps, not built
- No project tasks, no 1:1 status, no tasks-based timesheet lines (`CLAUDE.md`, employee dashboard section).
- Project-manager approval beyond the lead rule (for example approval by role) is not built.
- No email or push for notifications; in-app feed only (chapter 61).
- Over-allocation is only reported, never prevented.
- `GET /api/resources` (the People list) is not narrowed by people scope: any non-employee member with the module sees the whole list (names, manager, designation, login email; cost rate hidden unless admin). Treat the list as organisation-wide.
- `/api/resources/[id]/usage` and `/downtime` reads are not narrowed by team capability (any non-employee member with the module).
- Department is free text typed per person; two spellings are two departments.
- Not verified here: browser behaviour, migrations applied in production, leave accrual (policy accrual math was not read in this pass).

## Discrepancies
- CLAUDE.md says the settled test for hours-over-plan is "every non-rejected line is approved". The code (`lib/resources/variance-server.ts`) calls a month unsettled for a person if they have any `draft` or `submitted` line in it; rejected lines do not block. Code wins.
- CLAUDE.md lists `Hours over plan` visibility as "about someone you may see OR assigned to you"; the code matches, but `canAnswer` is true for any organisation admin even without a person record (`app/api/resources/enquiries/route.ts`).
- CLAUDE.md implies leave balances are updated on approval for any leave type; the code only writes a usage row when a leave policy exists for that type (`lib/resources/time-entries-server.ts`).
- CLAUDE.md says the `me/approvals` family is for employees; the code passes `teamAction: true`, which additionally enforces a custom role's Resources access for non-employee bases (`lib/api.ts`).
- CLAUDE.md's "bulk approve" has no stated cap; the route enforces a maximum (`MAX_BULK` in `app/api/resources/me/approvals/route.ts`).
