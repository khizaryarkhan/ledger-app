---
id: provider-sync-and-data-studio
title: Provider sync (QuickBooks, Xero, Sage Intacct), webhooks, Data Studio and the QuickBooks API passthrough
modules: [receivables, payables, accounting]
code: [lib/qbo-sync.ts, lib/qbo/**, lib/qbo-token.ts, lib/qbo-webhook-entities.ts, lib/xero-sync.ts, lib/sage-sync.ts, lib/qbo-ap-sync.ts, lib/batch/**, lib/qbo/passthrough.ts, app/api/webhooks/qbo, app/api/webhooks/xero, app/api/sync, app/api/qbo, app/api/xero, app/api/sage, app/api/batch, app/api/cron, inngest/functions/batch.ts, inngest/functions/qbo-sync.ts, inngest/functions/xero-sync.ts, vercel.json]
---
# Provider sync and Data Studio

## What this is
A customer's books may live in QuickBooks Online (QBO), Xero or Sage Intacct. The app connects to that system, copies customers, invoices, credit memos and payments into its own tables so that collections can run (the provider is the book of record and the app only mirrors it), and, through Data Studio, lets a person bulk import, edit and delete QuickBooks and Xero records from spreadsheets. An organisation with no provider uses the native ledger instead (see the accounting chapters). A mirrored organisation's native general ledger stays empty.

## Vocabulary
- **Mirrored**: copied from a provider; the provider owns it; the app must not post it to the native ledger. (lib/qbo-sync.ts, CLAUDE.md "One path per document type")
- **Incremental sync**: fetches only what changed since the last successful sync (minus a 10-minute safety margin), except customers, which are always fully fetched. **Full sync**: fetches everything and also runs the deletion sweep. (lib/qbo-sync.ts)
- **Soft delete**: `invoices.deleted_at` is set; the row stays. (db schema, lib/qbo-sync.ts)
- **Webhook**: a push from QuickBooks or Xero naming changed records; the app refetches those records. (app/api/webhooks/qbo/route.ts)
- **SyncToken**: QuickBooks' optimistic-lock counter on a record; an update must carry the current one. (lib/batch/commit-one.ts)
- **Data Studio**: the spreadsheet import / export / modify / delete tool under `/batch`. (lib/batch/entities.ts)
- **Job**: one row in `batch_jobs`; chunked jobs have a lease and a cursor (`processed_count`). (lib/batch/lease.ts)
- **Entity**: a Data Studio record type in the registry (invoice, bill, customer...). (lib/batch/entities.ts)
- **Passthrough**: the admin-only `qbo_api` tool that calls any QuickBooks endpoint. (app/api/qbo/api/route.ts)

## How it works

### Connections and schedule
- Tokens: `qbo_tokens` (per organisation, refresh token expiry recorded; a sync skips an organisation whose refresh token has expired, "reconnect in Settings"), Xero and Sage equivalents (Sage uses encrypted web-service credentials and opens a session per run). (inngest/functions/qbo-sync.ts, lib/sage-sync.ts)
- Scheduled runs are daily, not frequent. `vercel.json` crons (UTC): QBO 02:00, Xero 03:00, webhook replay 04:00, Sage 05:00, inbound-email reply capture 07:00, 07:30 and 08:00 for others. Separately the Inngest schedulers run QBO at 03:00 and Xero at 02:00. Source comments that say "every 30 minutes" or "hourly" do not match these schedules. Near-real-time freshness comes from webhooks. (vercel.json, inngest/functions/qbo-sync.ts, inngest/functions/xero-sync.ts)
- Manual: `POST /api/sync` (unified; body `full`, `provider`, `scope` of `ar` or `ap`), `POST /api/qbo/sync`, `/api/xero/sync`, `/api/sage/sync`. (app/api/sync/route.ts)

### What the QuickBooks sync does (`runQboSync`)
In order: customers (active and inactive), contacts, sub-customers (a customer with a parent is a **project**), estimates (always a full fetch), open invoices, credit memos (stored in `invoices` with `txn_type = 'CreditMemo'` and a `CM-` prefix on `qbo_id`, balance negative), paid invoices (for history and DSO), payments plus their applications and refund receipts (fail-soft step), auto-close of fully paid rows, self-heal, deactivation of customers and projects with no open AR, `paid_at` backfill, reconciliation totals, and a `qbo_sync_log` row. (lib/qbo-sync.ts)
- A new invoice lands at stage `New` with the syncing user as `collection_owner_id`. (lib/qbo-sync.ts)
- `payment_status`: balance at or below 0.005 is `Paid`; some paid with a balance is `Partially Paid`; else `Unpaid`. A fully paid invoice gets stage `Closed`; a reopened one (was Paid/Closed, now owed) gets stage `Open` and `paid_at` cleared. (lib/qbo-sync.ts)
- Invoice header only: there is no line detail or raw payload, so a ledger cannot be built from the mirror; every transaction would have to be refetched in full. (CLAUDE.md, lib/accounting/qbo-gl.ts)
- The incremental log's `qbo_total_ar` is the sum of mirrored `qbo_balance` on live non-credit-memo invoices, not the balance of only the day's changes. (lib/qbo-sync.ts)
- Sub-customers, customers with no open AR are set `Inactive` during sync (all three providers). (lib/qbo-sync.ts, lib/xero-sync.ts, lib/sage-sync.ts)
- Payables side (`lib/qbo-ap-sync.ts`, Xero equivalent) mirrors vendors, chart of accounts, items, tax rates, dimensions and bills into the `ap_*` and `accounts` tables; native Payables screens read them. Employees, classes, locations and tax codes also come through here. (lib/qbo-ap-sync.ts)
- After a sync or webhook the data-points resolver maps QuickBooks Class / Location / custom fields to rep and region (`resolveOrgQuietly`). (lib/data-points/)

### Deletions
- **QuickBooks**: a Delete, Void or Merge in QuickBooks soft-deletes the local invoice (`deleted_at` set, stage `Closed`) and keeps its last balance on the row. The absorbed customer of a merge is set `Inactive`. A Delete or Void of a payment refetches the invoices it settled; a deleted refund receipt is hard-deleted locally. (lib/qbo-sync.ts `syncTargetedEntities`)
- **Full-sync sweep**: invoices with a `qbo_id` (not `CM-`), not already deleted, that are absent from the complete QuickBooks fetch are soft-deleted. Guards: never on an incremental run, never on an empty fetch, and only if the number vanished is at most the larger of 25 or half of those held; otherwise nothing is swept and it is logged. (lib/qbo-sync.ts)
- **Xero and Sage do not soft-delete.** A Xero invoice DELETE webhook sets stage `Closed` and `payment_status` `Paid`; Xero's full sync has no absence sweep; a Xero contact DELETE or archive sets the customer `Inactive`. Sage's sync has no deletion handling at all. A deleted Xero or Sage invoice therefore reads as paid or stays as a stale open row, not as deleted. (lib/xero-sync.ts, lib/sage-sync.ts)

### Webhooks
- **QuickBooks** `POST /api/webhooks/qbo`: verifies the `intuit-signature` HMAC-SHA256 on the raw body with `QBO_WEBHOOK_VERIFIER_TOKEN` (mandatory in production; the route answers 503 if unset), returns 200 at once, processes in the background, de-duplicates the same entity/operation within two minutes and logs to `qbo_webhook_events`. Entities the app understands are in `lib/qbo-webhook-entities.ts` (AR: Invoice, Payment, CreditMemo, Customer, RefundReceipt; AP: Bill; plus accounts, items, vendors, classes and others). That list does not subscribe anything: the subscription is set in the Intuit developer portal. (app/api/webhooks/qbo/route.ts, lib/qbo-webhook-entities.ts)
- The webhook stores payments and their applications itself (`persistWebhookPayments`: upsert on `(org_id, qbo_id)`, fail-soft), so a morning payment is visible all day. The nightly run rewrites it. (lib/qbo-sync.ts)
- **Xero** `/api/webhooks/xero`: HMAC on `x-xero-signature` with `XERO_WEBHOOK_SIGNING_KEY`, categories INVOICE, CREDITNOTE, CONTACT, PAYMENT, with the intent-to-receive handshake. (app/api/webhooks/xero/route.ts)
- `GET /api/cron/replay-webhooks` re-runs failed or missed events daily. (vercel.json)

### What is mirrored vs posted
- Mirrored: customers, invoices, credit memos, payments, estimates, and the AP registers. Never posted to the native GL. (lib/qbo-sync.ts)
- `ingestOrgTransactions` (`lib/accounting/qbo-ingest.ts`) could write QuickBooks transactions into native journal entries but is called only from the CLI script `scripts/qbo-gl-ingest.ts`, and nothing in the app, sync or cron calls it. A synced organisation's native Trial Balance stays empty; the app must never present a QuickBooks report as its own Trial Balance. (CLAUDE.md, tests/architecture.test.ts)
- Purchase orders approved in Payables can be pushed to QuickBooks or Xero (`lib/po-push.ts`); invoices and bills are never pushed from the app except through Data Studio or the passthrough. (lib/po-push.ts)

### Data Studio: what it is
A set of pages under `/batch` driven by one registry. `lib/batch/entities.ts` declares, per entity, its sheet `columns`, `build` (row to payload), `toRows` (record to export rows) and the lists to resolve. A column must appear in all three or it lies: exported blank, or silently dropped on import. (lib/batch/entities.ts)

Capability groups:
- Full (upload, download, modify, delete): invoice, estimate, credit memo, sales receipt, refund receipt, receive payment, bill, expense, check, purchase order, vendor credit, bill payment, credit card credit, journal entry, deposit, transfer.
- No delete (upload, download, modify): time activity, customer, project, vendor, item, account, class, department, employee.
- Download only: trial balance, general ledger, budget.
- Unsupported with a stated reason: pay down credit card, inventory adjustment, bank statement, credit card statement. (lib/batch/entities.ts)
- A **project** is a QuickBooks Customer with `Job: true` and a parent, so only name, parent, contact and address can be set. Status, dates, budget and custom fields of a project live in a QuickBooks internal system the API cannot reach and are not available for any organisation. (lib/batch/entities.ts, CLAUDE.md)
- Provider: QuickBooks is detected first, then Xero. **Sage Intacct is not supported by Data Studio.** The Xero registry is smaller: contact, invoice, bill, credit note, quote (no delete), item, account, payment (download only). (lib/batch/provider.ts)

### Data Studio flows
1. **Import**: `upload/start` (QuickBooks: stages the rows as a chunked job; Xero: `chunked: false`, whole-job runner) then `upload/chunk` (nudge; processing is driven server-side) and `upload/validate` (dry-run build plus a duplicate document-number check; creates nothing). The legacy `upload/commit` runs a whole job for Xero and small jobs. (app/api/batch/upload/*)
2. **Modify**: an uploaded sheet of existing records goes through the same upload flow with operation modify.
3. **Delete**: `delete/search` finds records; `delete/commit` stages a chunked delete for QuickBooks and runs synchronously for Xero (`deleteXeroRecord`). (app/api/batch/delete/*)
4. **Bulk edit**: `bulk-edit/{meta,search,apply}` changes Class, Location, email or custom fields across transactions, chunked. Supported for QuickBooks transaction types only. (app/api/batch/bulk-edit/*)
5. **Undo**: `POST /api/batch/jobs/[id]/undo` only for imports; it deletes the QuickBooks records the job created (inline for up to 100, else background). (app/api/batch/jobs/[id]/undo)
6. **Scheduled imports**: a Google Sheet can be read hourly into an import job (`scheduled_imports`; `/batch/scheduled`). (inngest/functions/batch.ts, lib/batch/scheduled-runner.ts)
7. Download and template routes build spreadsheets with dropdown lists from the provider's lists. (app/api/batch/download, app/api/batch/template, lib/batch/dropdowns.ts)

### Data Studio: the one commit function
Every write to QuickBooks (import, modify, delete, bulk edit) runs through ONE shared per-record function, `commitOneDoc`, and one resumable engine in `lib/batch/lease.ts`. Fixing logic in one runner while another kept its own copy has shipped bugs before; the whole-job `commit-runner.ts` and the chunk runner now both call it. (lib/batch/commit-one.ts, lib/batch/chunk-runner.ts, lib/batch/commit-runner.ts)
- **Modify re-reads the record** and uses ITS fresh `SyncToken`, never the sheet's (the sheet's is stale by the time it is uploaded; a stale token produces QuickBooks' misleading "working on this at the same time" refusal). (lib/batch/commit-one.ts)
- **A modify of a record with lines is a full update**, not sparse, because the sheet carries no line ids and a sparse update would append lines. The existing `CustomField` values are merged forward. Records with no lines (customers and similar) get a sparse patch. (lib/batch/commit-one.ts `shapeModifyPayload`)
- **Safety check before an update** (`checkUpdateSafety`): refuses an update that would silently drop lines the sheet cannot model. It covers invoice, estimate, credit memo, sales receipt, refund receipt, bill, vendor credit, purchase order, expense, check, credit card credit, receive payment (invoice links), bill payment (bill links), journal entry and deposit. An estimate linked to an invoice by progress invoicing is refused. (lib/batch/update-safety.ts, lib/batch/commit-one.ts)
- **Creates** for the batchable entities go through the QuickBooks Batch endpoint, at most 30 per call; on a "duplicate document number" fault the function first checks whether a record was created in the last 5 minutes before accepting the failure. (lib/batch/commit-one.ts `commitDocsBatch`, lib/batch/chunk-runner.ts)
- **Resumable and durable**: `claimChunk` takes a lease (120 s) by an atomic update on the cursor, `recordItem` advances the cursor and result in one statement, each chunk has a 45 s time budget, at most 3,000 items. An Inngest chain (`run-batch-chunk-loop`) drives the job independent of any browser tab; the browser only polls. (lib/batch/lease.ts, inngest/functions/batch.ts)
- **Stuck jobs**: a chunked job is re-nudged, not failed, by the reaper and by the `batch-job-watchdog` cron every 15 minutes; it fails after about 20 minutes without progress with an honest count ("N of M attempted, the rest never attempted"). Legacy whole-job runs (Xero, small commits) fail after 5 minutes. (lib/batch/reap.ts, inngest/functions/batch.ts)
- QuickBooks rate: Batch endpoint requests are throttled by an in-app limiter below QuickBooks' own cap so that parallel jobs do not collide. (lib/batch/qbo-rate-limiter.ts)
- Known narrow risk: if QuickBooks accepts a create but the process dies before the result is recorded, a retry can duplicate the create and Undo cannot find it. (CLAUDE.md, lib/batch/lease.ts)

### The QuickBooks API passthrough (`qbo_api`)
`POST /api/qbo/api` calls any QuickBooks endpoint with the organisation's stored token. Admin only (`company_admin` / `super_admin`). Requests are classified read, write or delete (a path or parameter containing delete or void is a delete; an unknown path is classified by its HTTP method). Writes need the `mcp:accounting_system` scope, deletes also `mcp:delete`, sends and payment actions `mcp:sensitive`; an organisation can switch off AI writes and deletes (`organisations.ai_writes_enabled`, `ai_deletes_enabled`). A write or delete is first returned as a preview and applied only with a signed confirmation token bound to the exact request; each write carries a `requestid` for idempotency. Batch requests carry at most 30 items; uploads at most 3 MB; PDFs are returned as short-lived signed links. Every call is audited as `qbo_api_call`; a successful change triggers a sync event. (lib/qbo/passthrough.ts, app/api/qbo/api/route.ts, lib/qbo/file-link.ts)

## Rules the system enforces
- A mirrored invoice is never posted to the native ledger, and a customer payment on it is refused here ("record it in QuickBooks/Xero/Sage"). (app/api/invoices/[id]/payment/route.ts)
- The deletion sweep runs only on a full QuickBooks sync, never on an empty fetch, and never when more than the cap would vanish. (lib/qbo-sync.ts)
- The QuickBooks webhook is rejected without a valid HMAC; in production an unset verifier token is a 503. (app/api/webhooks/qbo/route.ts)
- Data Studio modify always uses the freshly read SyncToken and full-updates records with lines. (lib/batch/commit-one.ts)
- Data Studio refuses an update that would drop unmodelled lines, and an estimate linked to an invoice. (lib/batch/update-safety.ts)
- Delete exists only for the entities in the Full group; Undo only for imports. (lib/batch/entities.ts, app/api/batch/jobs/[id]/undo)
- Employee records are refused through Data Studio's AI path and the AI route layer redacts personal identifiers. (CLAUDE.md MCP section, lib/mcp/policy.ts)
- Passthrough needs an admin, the scope, the organisation switch and a confirmed token for any change. (lib/qbo/passthrough.ts)
- Timestamps and dates written to the invoice row come from the provider's own date strings, not through a `Date`. (lib/qbo-sync.ts)

## What it reads and writes
Tables (see docs/bible/generated/schema.md): `qbo_tokens`, `qbo_sync_log`, `qbo_webhook_events`, `invoices`, `customers`, `projects`, `contacts`, `estimates`, `payments`, `payment_applications`, `refund_receipts`, `journal_entry_ar_lines`, `deposits`, `accounts`, `ap_suppliers`/`parties`, `ap_items`, `ap_bills`, `ap_tax_rates`, `ap_dimensions`, `employees`, `batch_jobs`, `scheduled_imports`, `field_mappings`/`mappings`, Xero and Sage token tables, `audit_events`.

## Screens and routes
- Pages: `/batch`, `/batch/upload`, `/batch/modify`, `/batch/delete`, `/batch/download`, `/batch/bulk-edit`, `/batch/scheduled`, `/batch/history`, `/batch/e/[entityId]`, `/settings/integrations`. (docs/bible/generated/pages.md)
- Routes: `/api/sync`, `/api/qbo/*`, `/api/xero/*`, `/api/sage/*`, `/api/webhooks/qbo`, `/api/webhooks/xero`, `/api/cron/{qbo-sync,xero-sync,sage-sync,replay-webhooks,sync-inbound-ar}`, `/api/batch/*`, `/api/qbo/api`. (docs/bible/generated/routes.md)

## Ask the user when...
- Which system the data lives in. QuickBooks, Xero and Sage behave differently: delete handling, pay links, Data Studio support.
- The user asks to "delete" or "void" something in QuickBooks: confirm the exact records and that they understand the passthrough or Data Studio will change their real books.
- A bulk change or import: ask them to read the dry-run (validate) result first; confirm the entity, count and whether to update or create.
- A modify sheet is old: ask them to re-download first; the record may have changed in QuickBooks.
- A figure here differs from QuickBooks: ask whether a sync ran (daily; webhook for live changes) and whether the record was deleted or merged there.
- The organisation has both a QuickBooks and Xero connection: confirm which one is meant.

## Never do / the system refuses
- Never write `invoices` money fields, `qbo_balance` or `deleted_at` by hand; the sync owns them.
- Never present a QuickBooks report as the app's own Trial Balance, or ingest provider transactions into the native GL outside the CLI.
- Never run a full Data Studio update on a record whose lines the sheet does not model; the safety check refuses it.
- Never retry a failed create blindly: check QuickBooks for a duplicate first.
- Never use the passthrough for a non-admin or an AI connection that lacks the scopes; never echo secrets, tokens or personal identifiers.
- Never assume Xero or Sage deleted invoices will disappear.
- Do not use Data Studio for Sage Intacct.

## Known gaps, not built
- No Xero or Sage deleted-invoice detection (no soft delete, no absence sweep). (lib/xero-sync.ts, lib/sage-sync.ts)
- Xero writes no `payments` / `payment_applications` rows, and Sage none either, so historical aging for those organisations relies on `paid_at` and balances. (lib/xero-sync.ts, lib/sage-sync.ts)
- Native GL ingestion from QuickBooks is shadow-only and its history cutoff is undecided. (CLAUDE.md, scripts/qbo-gl-ingest.ts)
- Data Studio: no Sage; QuickBooks-only bulk edit; no line-level deposit removal investigation closure noted in CLAUDE.md (the safety module now treats deposits as carrying line ids). (lib/batch/update-safety.ts)
- Projects cannot carry status, dates, budget or custom fields. (lib/batch/entities.ts)
- QuickBooks' 10-concurrent-request limit is not tracked by the passthrough. (CLAUDE.md)
- QuickBooks Payments API scope is requested only when `QBO_PAYMENTS_SCOPE=1`, which is not enabled. (CLAUDE.md)
- Nothing here was run against a live provider or opened in a browser by this chapter's author.

## Discrepancies
- CLAUDE.md and `lib/ar-aging.ts` comments say invoices deleted in "QuickBooks/Xero" are soft-deleted. Only QuickBooks sets `deleted_at` (Delete, Void, Merge, full-sync sweep). Xero's DELETE webhook marks the invoice `Closed` and `Paid`; Sage does nothing. (lib/qbo-sync.ts, lib/xero-sync.ts, lib/sage-sync.ts)
- Source comments say the QBO sync runs every 30 minutes, Xero every 30 minutes, replay webhooks hourly. The real schedules are daily (see Connections and schedule), plus webhooks; QuickBooks and Xero are scheduled twice a day by two systems (Vercel cron and Inngest, at 02:00 and 03:00 UTC in opposite order). (vercel.json, inngest/functions/qbo-sync.ts, inngest/functions/xero-sync.ts)
- CLAUDE.md lists an "open investigation" on removing lines from a QuickBooks Deposit via Data Studio; `update-safety.ts` now classes deposits as carrying line ids and allows them. (lib/batch/update-safety.ts)
- CLAUDE.md says a reopened invoice goes back to a stage like `New`; the QuickBooks and Xero syncs set the literal stage `Open`, which is not in the default stage list. (lib/qbo-sync.ts, lib/xero-sync.ts, lib/stages.ts)
- CLAUDE.md describes Data Studio's modify as a single flow; in code the legacy whole-job `commit-runner.ts` still exists for Xero and small jobs, but it calls the same `commitOneDoc`. (lib/batch/commit-runner.ts)
