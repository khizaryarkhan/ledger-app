---
id: receivables-and-collections
title: Receivables and collections (invoices, stages, board, promises, disputes, escalations, aging)
modules: [receivables]
code: [lib/stages.ts, lib/portal.ts, lib/portal-response.ts, lib/escalation-types.ts, lib/ar-aging.ts, lib/ar-currency.ts, lib/receivable-composition.ts, lib/next-action.ts, lib/workspace-queue.ts, lib/board-contact.ts, lib/promise-sweep.ts, lib/promise-sweep-server.ts, lib/receivables/rep-scope.ts, lib/rep-scope.ts, app/api/invoices, app/api/disputes, app/api/responses, app/api/reports/ar-snapshot, inngest/functions/chase.ts]
---
# Receivables and collections

## What this is
The Receivables module is the collections side of the product: a working list of open customer invoices (the Collections Board), the state each one is in (stage, promise, dispute, escalation), and the reports that total what customers owe. An invoice here is either a copy of an invoice that lives in QuickBooks, Xero or Sage Intacct, or an invoice created natively and posted to this app's own ledger. Which one it is decides what the app may change. This chapter is about the invoice row and the collections workflow around it; the emails and portals are in chapter 21, the sync in chapter 22, the native ledger in the accounting chapters.

## Vocabulary
- **Mirrored invoice**: a row in `invoices` written by a provider sync. It carries a provider id (`qbo_id`, `xero_id` or `sage_intacct_id`) and a provider balance (`qbo_balance`, `xero_balance`, `sage_intacct_balance`). The provider's books are the truth; the app only reads them. (lib/qbo-sync.ts, lib/xero-sync.ts, lib/sage-sync.ts)
- **Native invoice**: a row bridged from a posted ledger entry. It has `journal_entry_id` and no provider id. Its `paid`, `payment_status` and `paid_at` are derived from settlement links by one function. (lib/ar-aging.ts, lib/accounting/documents.ts `syncNativeInvoicePaid`)
- **Credit memo**: a row in `invoices` with `txn_type = 'CreditMemo'` (provider ids may start `CM-` or `CN-`). Its balance is negative when unapplied. (lib/receivables/rep-scope.ts, lib/ar-aging.ts)
- **Stage** (`invoices.collection_stage`): the one dynamic state of an invoice on the board. Stored by its immutable `key`; the label can be renamed per organisation. (lib/stages.ts)
- **Promise / commitment**: a promise-to-pay event, one row in `invoice_promises`. The stage key is `Promised`, shown to people as "Committed". (lib/stages.ts)
- **Dispute**: a row in `invoice_disputes` with a category and a status. (lib/portal-response.ts)
- **Escalation**: stage `Escalated` plus an owner (`escalated_to_*`) and a type that says why. (lib/escalation-types.ts)
- **Open balance**: what is still owed. Mirrored: the provider balance. Native: total minus paid. (lib/receivables/rep-scope.ts `openBalance`, app/api/reports/ar-snapshot/route.ts)
- **Collector / rep**: a user linked to a `reps` record who sees only their own book. Tiers `rep`, `rd`, `ed`. (lib/rep-scope.ts)

## How it works

### Where an invoice comes from
1. Provider sync creates or updates the row from QuickBooks / Xero / Sage (chapter 22). New rows get stage `New` and the connecting user as collection owner. (lib/qbo-sync.ts, lib/xero-sync.ts)
2. A native invoice is created only through the ledger posting path (`/api/documents/Invoice`), which bridges a row into `invoices`. `POST /api/invoices` does not exist; `/api/invoices` is read-only. (app/api/invoices/route.ts)
3. `GET /api/invoices` returns every invoice of the organisation that is not soft-deleted, including Paid ones and credit memos, newest due date first. Callers must filter open ones themselves. Reps get only their book. (app/api/invoices/route.ts)

### Stages
Default stages in order: `New`, `Scheduled`, `Reminder Sent`, `Awaiting`, `Promised` (label "Committed"), `Retention`, `Disputed`, `Escalated`, `On Hold`, `Closed`. An organisation may rename labels, recolour, hide and add stages; its list is stored on the organisation (`organisations.stages`). (lib/stages.ts, docs/bible/generated/schema.md)
- Locked stages that cannot be renamed, deleted or hidden: `New`, `Promised`, `Disputed`, `Closed`. `Retention` is always ensured to exist. `Second Notice` and `Final Notice` are retired; an invoice still on them reads as `New`. (lib/stages.ts)
- Exception stages (the chase loop has stalled and a person must act): `Disputed`, `Escalated`, `On Hold`. Only these get coloured chips on the board. (lib/stages.ts)
- Display states richer than the stored stage: Escalated shows owner and type; Disputed shows the reason; a `Promised` invoice whose promise date has passed shows as "Broken commitment". (lib/stages.ts, lib/promise-sweep.ts)
- A reopened provider invoice is given stage `Open` (not one of the defaults) and `paid_at` cleared; the label resolver passes unknown values through as text. (lib/qbo-sync.ts, lib/xero-sync.ts, lib/stages.ts `resolveStageLabel`)
- When an invoice is fully paid the sync sets stage `Closed`; a native invoice fully settled is also set `Closed`, and a native one whose settlement is removed returns from `Closed` to `New`. (lib/qbo-sync.ts, lib/accounting/documents.ts `syncNativeInvoicePaid`)

### Promises (commitments)
Lifecycle of `invoice_promises.status`: `Active` on creation, then `Superseded` (replaced), `Met` or `Broken`. (docs/bible/generated/schema.md, lib/promise-sweep.ts)
1. A promise is created by: the customer portal, a staff action on an invoice (`POST /api/invoices/[id]/promises`, `POST /api/invoices/[id]/response` type `promise`), or setting `promiseDate` through `PATCH /api/invoices/[id]` or the bulk stage update. `source` is `Customer Portal`, `Rep` or `Accountant`. `amount` null means the full balance. (app/api/invoices/[id]/promises/route.ts, app/api/invoices/[id]/response/route.ts, app/api/invoices/[id]/route.ts, lib/portal-response.ts)
2. After any promise or dispute event the function `recomputeInvoiceState` recomputes the cached fields on the invoice: `promise_date`, `promise_amount`, `promise_source`, `has_open_dispute`, `automations_paused`, `dispute_reason`, `dispute_date`, and the stage. (lib/portal.ts)
3. The daily sweeps run at 08:00 UTC through Inngest: first "kept" (any Active promise whose invoice is `Paid` becomes `Met`, whatever the promise date), then "broken" (an Active promise whose date is strictly before today, still not paid, becomes `Broken`). Kept always runs first, so an invoice paid on or after its promise date counts as kept. Each flip writes a `communications` row on channel `Promise`. (lib/promise-sweep-server.ts, lib/promise-sweep.ts, inngest/functions/chase.ts)
4. The sweep never changes the invoice's stage. The next call to `recomputeInvoiceState` (any later promise or dispute event on that invoice) finds no Active promise and returns a managed stage (`Promised`, `Disputed`) to `New` and clears the cached promise date. (lib/promise-sweep.ts header, lib/portal.ts)
5. Promise dates are `YYYY-MM-DD` strings, compared as strings, never turned into `Date`. Today for the sweep is the UTC date. (lib/promise-sweep.ts, lib/promise-sweep-server.ts)

### Disputes
- Categories: `Wrong Amount`, `Already Paid`, `Goods/Service`, `Duplicate`, `Other` (an unknown category is saved as `Other`). Status: `Open`, `Under Review`, `Resolved`, `Rejected`. Outcomes: `Invoice corrected`, `Credit issued`, `Customer agreed to pay`, `Written off`, `Rejected`. (lib/portal-response.ts, lib/portal.ts, app/api/disputes/[id]/route.ts)
- Raising a dispute (portal or staff) auto-assigns it to the invoice's collection owner (staff: else the raiser), sets `has_open_dispute` and `automations_paused`, and sets stage `Disputed` through `recomputeInvoiceState`. A dispute wins over a promise in the derived state. (app/api/invoices/[id]/disputes/route.ts, lib/portal.ts)
- "Latest action wins": if the newest Active promise is newer than the newest open dispute, the open disputes are auto-resolved with outcome "Customer agreed to pay". (lib/portal.ts)
- Staff actions: acknowledge (`Under Review`), resolve or reject with outcome/resolution, reassign (`PATCH /api/disputes/[id]`); each status change writes a `communications` row on channel `Dispute` and recomputes the invoice. (app/api/disputes/[id]/route.ts)
- `POST /api/invoices/[id]/response` is the canonical switch: `promise` resolves open disputes and records the promise; `dispute` raises one; `clear` resolves disputes, supersedes active promises and clears the cached fields. (app/api/invoices/[id]/response/route.ts)

### Escalations
- Moving an invoice to `Escalated` stamps `escalated_at` (server clock) and takes an assignee (`escalated_to_user_id` / `_name` / `_email`), a type and a note. Moving away from `Escalated` clears all escalation fields on the server. (app/api/invoices/[id]/route.ts)
- Types: Handed Over, Final Account Agreement, Forward Invoicing, Disputed, Certification Pending, Payment Plan, Legal Review, Insolvency Risk, Other. The stage stays `Escalated`; the type is the "why". Adding a type means editing the one list. (lib/escalation-types.ts)
- The owner is notified by a digest email and a private no-login owner portal (chapter 21).

### The Collections Board
- Rows are open invoices grouped customer then project. Hidden by default: future-dated invoices (the toggle "Show future-dated (N)"). The board mutates state, so it uses a toggle, not an as-at date picker. (app/(app)/board/page.tsx, lib/format.ts `isWithinAsAt`)
- **Next best action** (`computeNextAction`): reply first if the customer answered; owned escalation shows "With <name>"; open dispute is "Resolve dispute"; `Retention` awaits sign-off; a promise date in the past is "Call - broke promise"; a promise date ahead is "Awaiting payment"; not yet due is no action; no email on file is "Add email"; otherwise ladder: never chased gives first reminder; chased fewer than 7 days ago waits; over 90 days overdue or 5+ chases gives Escalate; over 30 days overdue or 3+ chases gives Call; else Chase again. (lib/next-action.ts)
- **Workspace** (one card per customer) uses the same ladder. Overdue money is split into collectable versus blocked (disputed, covered by a live commitment, with an owner, held for retention). Totals are per currency; ranking adds currencies only as a unitless score. (lib/workspace-queue.ts)
- **Composition strip** classifies each open invoice into exactly one of 13 categories by first match (legal and insolvency, disputed, final account, retention, certification pending, payment plan, escalated other, escalated untyped, forward invoicing, handed over, committed, in collection, not yet due), grouped blocked / workable / current. (lib/receivable-composition.ts)
- A customer or project band's "last contact" is the newest of its invoices' last email or chase, a chase logged on an invoice, and a chase logged on the band. (lib/board-contact.ts)
- Rep portal and mobile show only the caller's book; see rules below.

### Daily automated chase
`chaseScheduler` (08:00 UTC) queues one job per organisation. For each contact with `receives_auto = true` and `next_send_at` empty or due, it gathers that customer's (or project's) invoices, skipping Paid / Written Off, nothing owed, stage in `Disputed`, `On Hold`, `Promised` (or legacy `Promise to Pay`), `automations_paused`, and soft-deleted rows. It picks the email template by stage (and by escalation type when a template exists for that pair); no template for the stage means no email. `next_send_at` advances only after a confirmed send, by the template's `send_interval_days` (default 7). (inngest/functions/chase.ts, lib/email-template.ts)
- Stages `Escalated` and `Retention` are not in the pause list, so an escalated invoice can still be auto-chased. (inngest/functions/chase.ts `PAUSE_STAGES`)
- The legacy `GET /api/cron` and `POST /api/cron/trigger` do the same by hand; the first is not scheduled in `vercel.json`. (app/api/cron/route.ts, vercel.json)

### How an invoice is paid down
- **Mirrored**: a customer payment is recorded in QuickBooks/Xero/Sage; the next sync or webhook updates `paid`, the provider balance, `payment_status` (`Unpaid`, `Partially Paid`, `Paid`) and `paid_at`. A zero balance is `Paid` and stage `Closed`. Payment rows go in `payments` and `payment_applications` (QuickBooks only). (lib/qbo-sync.ts, lib/qbo/payment-mapping.ts)
- **Native**: `POST /api/invoices/[id]/payment` posts a real Payment through the ledger (Dr Undeposited Funds, Cr A/R) with a required `paidDate`; `paid` is then recomputed from the settlement links. `paid_at` is the date of the latest settling document, never today. (app/api/invoices/[id]/payment/route.ts, lib/accounting/documents.ts)

### "As at" reporting
- A receivable exists from the day it is invoiced. An invoice dated after the report date is not receivable then; an invoice with no date is always kept. (lib/format.ts `isWithinAsAt`)
- Today's figures use each provider's own balance and due date. Historical figures use QuickBooks' own aged-receivable report when connected, else the local event engine. `live=1` means "the caller's local today", so a local date is not mistaken for a historical one. (app/api/reports/ar-snapshot/route.ts)
- The local engine buckets by days past due: `Current` (0 or less), `1-30`, `31-60`, `61-90`, `90+`. For today it trusts the provider balance; for a past date it reconstructs from applications and `paid_at`. (lib/ar-aging.ts)
- Totals are kept per currency and never added across currencies; the headline is home currency, or the single currency when everything open is in one other currency. (lib/ar-currency.ts)

## Rules the system enforces
- Invoices deleted at the provider are soft-deleted (`deleted_at` set, stage `Closed`), keep their last balance on the row, and must be excluded by every query that totals or lists receivables. (lib/qbo-sync.ts, lib/ar-aging.ts, app/api/invoices/route.ts)
- `PATCH /api/invoices/[id]` accepts only: `collectionStage`, `disputeReason`, `disputeDate`, `promiseDate`, the `escalatedTo*` fields, `escalationType`, `escalationNote`, `escalatedAt`, `billingEmail`. Money, balance, ids and customer cannot be changed through it. (app/api/invoices/[id]/route.ts)
- Setting `promiseDate` or `disputeReason` through `PATCH` also inserts the matching `invoice_promises` / `invoice_disputes` row and recomputes state, so the event tables stay the single source of truth. (app/api/invoices/[id]/route.ts)
- A promise or dispute recompute sets the stage to `Disputed` or `Promised` even if the invoice was `Escalated`, and does not clear the escalation columns (only the PATCH route clears them when the stage changes). Paid and `Closed` invoices are never touched. (lib/portal.ts)
- Recording a payment on a mirrored invoice is refused with 409 ("managed in QuickBooks / Xero / Sage"); only invoices with a ledger entry accept it. (app/api/invoices/[id]/payment/route.ts)
- Native `paid` / `payment_status` / `paid_at` have exactly one writer; nothing else may set them. (lib/accounting/documents.ts)
- Reps may read and act only on invoices in their book: project invoices by the project's rep, otherwise the customer's rep; `rd`/`ed` tiers also see direct reports. Admins and users with no linked rep are unrestricted. Single-invoice actions (read, patch, delete, promise, dispute, response, bulk-delete) check scope per id. (lib/receivables/rep-scope.ts, lib/rep-scope.ts)
- Open balance for mirrored rows: `qbo_balance` if present, else `xero_balance` (floored at 0), else total minus paid. (lib/receivables/rep-scope.ts, app/api/reports/ar-snapshot/route.ts)
- Written-off invoices are not receivable and are skipped by aging and statements; nothing in the app now writes `Written Off`; deleted provider invoices are soft-deleted instead. (lib/ar-aging.ts, lib/qbo-sync.ts)
- A soft-deleted invoice's promises are never swept. (lib/promise-sweep.ts)
- `isPaidOrClosed` (composition) also treats stage `Closed` as settled; the aging engine deliberately does not, because stage is a collection field a person can set without payment. (lib/receivable-composition.ts, lib/ar-aging.ts)

## What it reads and writes
Tables (see docs/bible/generated/schema.md): `invoices`, `invoice_promises`, `invoice_disputes`, `communications`, `contacts`, `customers`, `projects`, `reps`, `payments`, `payment_applications`, `journal_entry_ar_lines`, `deposits`, `refund_receipts`, `organisations` (stages), `email_templates`, `audit_events`, `batch_jobs`.

## Screens and routes
- Pages: `/board`, `/dashboard`, `/invoices`, `/invoices/[id]`, `/reports`, `/ar-report`, `/smart-views`, `/tasks`, `/automations`, `/performance`, `/conversations`, `/email-history`, `/rep-portal`. (docs/bible/generated/pages.md)
- Routes: `GET /api/invoices`, `GET|PATCH /api/invoices/[id]`, `POST /api/invoices/[id]/promises`, `/disputes`, `/response`, `/payment`, `GET /api/invoices/[id]/timeline`, `POST /api/invoices/batch-update`, `GET /api/responses`, `PATCH /api/disputes/[id]`, `GET /api/reports/ar-snapshot`, `/ar-aging`, `/ar-reconcile`, `/executive-overview`. (docs/bible/generated/routes.md)

## Ask the user when...
- The invoice number matches more than one row: `invoice_number` is display only and not unique; confirm customer, project and amount. (docs/bible/generated/schema.md)
- The user says "mark it paid" or "record the payment": ask whether the invoice is native (record here) or mirrored (the payment must be entered in the provider).
- A promise has no date, or the user says "partial": ask the amount; null means the full balance.
- A stage name is given: stage labels are renameable; confirm which stage key (for example "Committed" is key `Promised`).
- Escalating: ask who owns it, the type, and a note; the type drives which template is used.
- "As at" date: ask whether they want today's live position or a past date; the two use different engines.
- More than one currency is open: ask which currency to report; never add across currencies.
- The customer has several projects with different contacts: ask which project or entity before chasing (chapter 21).

## Never do / the system refuses
- Never call `DELETE /api/invoices/[id]` or `POST /api/invoices/bulk-delete`: both hard-delete the row (`db.delete`) with no ledger or provider check. A mirrored open invoice returns on the next sync; a native one is left orphaned in the A/R control account. (app/api/invoices/[id]/route.ts, app/api/invoices/bulk-delete/route.ts)
- Never write `paid`, `qbo_balance`, totals or `payment_status` directly or assume a stage change moves money.
- Never set stage `Disputed` or `Promised` with `batch-update` expecting dispute or promise records: bulk stage changes set the stage column directly and do not recompute (a bulk `promiseDate` does insert a promise). Use `/response`. (app/api/invoices/batch-update/route.ts)
- Never treat a deleted invoice as owed, or chase it.
- Never record a customer payment for a mirrored invoice here.
- Do not send customer email without the user's explicit yes (chapter 21).

## Known gaps, not built
- No cap on stale Active promises: the staff routes (`/promises`, `PATCH`, `/response` type `promise`) do not supersede an earlier Active promise; only the portal submit and `/response` type `clear` do. An older Active promise with a past date can be swept to `Broken` even when a newer valid promise exists. (app/api/invoices/[id]/promises/route.ts, app/api/portal/[token]/submit/route.ts)
- `bulk-send`, `batch-update` and `notify-owners` do not check rep scope per invoice. (verified by absence in those routes)
- Customer statement and portal statement PDFs, and `/api/statements/export-pdf`, do not filter `deleted_at`. (app/api/customers/[id]/statement/route.ts, app/api/portal/[token]/statement/route.ts)
- Aging historical limits: a direct credit-memo-to-invoice application is not captured by the local engine; a "Paid" invoice with no `paid_at` and no applications is dropped from all historical dates. (lib/ar-aging.ts)
- Sync marks customers and projects `Inactive` when they have no open AR. (lib/qbo-sync.ts STEP 8b)
- Collections Board, rep portal and receivable screens were not exercised in a browser by this chapter's author.

## Discrepancies
- CLAUDE.md says an invoice deleted "in QuickBooks/Xero" is soft-deleted. Only QuickBooks sets `deleted_at`; Xero's delete webhook sets stage `Closed` and payment status `Paid` instead (see chapter 22). (lib/xero-sync.ts)
- CLAUDE.md describes the chase pausing on disputes, holds and commitments but not which stages: the code pauses only `Disputed`, `On Hold`, `Promised` (and `automations_paused`); `Escalated` and `Retention` are still chased. (inngest/functions/chase.ts)
- CLAUDE.md lists the default stages without `Open`; the QuickBooks and Xero syncs still assign stage `Open` to a reopened invoice. (lib/stages.ts, lib/qbo-sync.ts, lib/xero-sync.ts)
- CLAUDE.md implies every send path supersedes old promises; only the portal submit and the `clear` response do. (app/api/portal/[token]/submit/route.ts, app/api/invoices/[id]/response/route.ts)
- CLAUDE.md says the daily broken-promise function is the only scheduled promise sweep; correct, and `/api/cron` shares the same code but is not scheduled. (inngest/functions/chase.ts, vercel.json)
