---
id: engineering-gotchas
title: Engineering gotchas (traps that have already bitten the team)
modules: [all]
code: [db/index.ts, db/migrations, lib/format.ts, tests/architecture.test.ts, tailwind.config.js, app/globals.css, components/form-kit.tsx]
---
# Engineering gotchas

## What this is
A short list of traps in this codebase that caused real incidents. An agent reading code, answering a developer, or explaining a strange number should know these. Most are enforced by `tests/architecture.test.ts` and sibling guard tests; a rule marked "guarded" fails the build if reintroduced.

## Vocabulary
- **neon-http**: the database driver; each statement is a separate HTTP request.
- **View**: `customers` and `ap_suppliers` are views over the single `parties` table.
- **Guard test**: a test that scans source for a bad pattern and was proven to fail on the real defect.

## How it works
Read each rule as: the rule, then why.

### Database
- **No transactions.** `db.transaction()` throws on neon-http. Validate first, write once (one multi-row statement), or compensate with loud logs; make exactly-once actions a single `UPDATE ... WHERE ... RETURNING`. Why: a mid-way failure leaves partial writes and nothing rolls back. (db/index.ts)
- **Migrations are hand-checked.** Each chunk between `--> statement-breakpoint` must be exactly one SQL command (a `DO $$ ... $$` block counts as one), and each journal entry's `when` must be strictly greater than the previous. Why: a two-command chunk fails the prepared statement, and an equal or older `when` is silently skipped. Migrations run inside `vercel-build`, so a bad one fails the deploy after the push. Guarded. The latest migration on disk is `0155_data_points_mapping` (`when` 1796300000000). (db/migrations, tests/architecture.test.ts)
- **Two grandfathered exceptions**: `0016`/`0017` have old `when` values and were skipped (healed by `0085`); `0018` is on disk but not in the journal and must not be added. Why: adding it would replay bare `ADD COLUMN` statements against databases that already have them. (CLAUDE.md, tests/architecture.test.ts)
- **A column the app writes with no migration is a time bomb** until someone migrates a fresh database. After any migration run `npm run db:verify`, which proves the database matches `db/schema.ts` (columns, widths, nullability). Why: `tsc` and unit tests cannot see schema drift. (scripts/verify-schema.ts)
- **Know which database you are on**: one Neon project, two branches: `production` and a stale `vercel-dev` that `.env.local` points to. Run `npm run db:whoami` before trusting any query. Why: both hold convincing real-looking data and have been mistaken for each other. Local data is not production data. (scripts/db-identity.ts)
- **Views have no primary key, so `GROUP BY view.id` fails.** `customers` and `ap_suppliers` are views over `parties`; aggregate in a subquery and join it. New foreign keys must target `parties.id`, and `ON CONFLICT` does not work through the views. Why: Postgres cannot infer functional dependence on a view column; the failure is a 500 that no unit test sees. Guarded. (tests/architecture.test.ts)
- **A correlated subquery in a single-table drizzle select can silently match nothing.** Drizzle renders the outer column unqualified, so `"entry_id" = "id"` compares the inner table with itself. Qualify by hand or check `.toSQL()`. Why: it returns 0 or null with no error; two list screens showed zero for this reason.
- **`invoices.source` and `ap_bills.source` do not reliably mean native.** Use `journal_entry_id` or the provider id column to tell ours from theirs. Why: both default to `native` and the syncs do not consistently overwrite them.
- **Quantities and money have different rounding helpers** (`roundQty`/`nQty` 6dp, `round4`/`n4` money at 4dp, `round6`/`n6` unit cost). Never use one helper for both, never hand-write `0.0001` as "zero quantity" (use `QTY_EPSILON`). Why: a 4dp helper silently truncated quantities after the columns were widened. Guarded. (lib/inventory/round.ts)

### Dates, money and display
- **A date is a date.** A date-only value (`YYYY-MM-DD`) is never turned into a `Date` and formatted locally. Use `lib/format.ts` (`formatDate`, `formatDateShort`, `dateParts`, and so on). `new Date("2026-09-15")` is UTC midnight and reads as the previous day west of Greenwich; appending `T00:00:00Z` is the same bug. Why: a client saw a due date one day early. Guarded.
- **For "today" in the viewer's timezone use `localToday()`, never `toISOString().slice(0,10)`.** Why: that is UTC and drops genuinely-issued invoices near midnight. Server jobs with no viewer use UTC `today()` on purpose. Guarded. (lib/format.ts)
- **Receivables are as at a date**: an invoice dated after the report date is not receivable then; use `isWithinAsAt`. A deleted invoice is never receivable: every AR total filters `deleted_at`. Why: post-dated and deleted invoices once inflated receivables. (lib/format.ts, tests/ar-deleted-invoices.test.ts)
- **Money display goes through `lib/format.ts`** (minimum 2 decimals, up to 6; quantities up to 5 decimals); nothing builds its own currency formatter. Why: nine private formatters rounded to whole numbers. Guarded. The customer portal keeps its own formatter by decision. (lib/format.ts)
- **Never add amounts across currencies.** Report per currency. (lib/ar-currency.ts)
- **Ledger columns are `numeric(14,2)` as `.toFixed(2)` strings** in drizzle. (db/schema.ts)

### Next.js and Vercel
- **Next 14 caches the database's own `fetch()` calls inside a GET route handler.** Any polled GET route that reads the database needs `export const fetchCache = "force-no-store"` and `revalidate = 0`. Why: the EDI gateway poll returned the same empty answer for ever, and a cached credential check would let a revoked credential keep working. (app/api/public/edi-gateway/**)
- **`x-app-path` and `x-app-method` are set only by middleware.** Never read them on a route that middleware leaves unstamped (cron/public) as authority. Why: a client could spoof them. (middleware.ts)
- **Vercel functions have hard limits** (about 4.5 MB request body, per-route `maxDuration`); upload big files straight to Blob from the browser. Why: serverless bodies are capped. (app/api/documents/attachments/blob-token)
- **A local `next build` can fail for missing real keys** (Stripe, Intuit) at page-data collection: an environment gap, not a type error. CI runs `tsc --noEmit` and vitest, not `next build`. `vitest` is pinned to `^2`. (CLAUDE.md "Run it", ci.yml)
- **Pure vs server files**: anything a client component imports must not import `db`. Convention: `foo.ts` pure/client-safe, `foo-server.ts` touches the database (`lib/modules.ts` vs `lib/modules-server.ts`). Why: server code in a client bundle.
- **`unpdf` stays an external package** (`serverComponentsExternalPackages`) because it uses `import.meta`. (next.config.js)

### Styling and UI
- **Never build Tailwind class names at runtime.** The scanner reads only literal strings; use explicit ternaries. Tailwind `content` includes `lib/**` so classes defined in shared lib files work. Why: dynamic classes render unstyled silently. (tailwind.config.js)
- **`text-stone-600` is near-white in Light theme**; do not use it for text. Use `text-stone-400` for secondary and `text-stone-500` for "empty/never". Why: the stone scale is theme-variable and inverted. (app/globals.css)
- **A native `<select>`'s option popup follows the select element's own `background-color`, not `color-scheme`.** Give it an opaque dark background; `bg-transparent` renders a white popup. (components/form-kit.tsx)
- **No `confirm()`, `alert()` or `window.confirm()`.** Use `await askConfirm(...)` and `tell(...)` from `lib/dialogs.ts`; with no host mounted `askConfirm` answers false. Guarded. (tests/no-native-dialogs.test.ts)
- **Colour on the Board means exception only**; never use `STAGE_COLOR_CLASSES[...].badge` on a dark surface (near-white pill). (lib/stages.ts)
- **A submit button moved out of a `<form>` into a drawer `footer` needs `form="<id>"`**, or it stops submitting and stops honouring `required`. (CLAUDE.md "side drawer")

### Domain traps
- **One creation path per record.** A second form for the same record carries its own fields, endpoint and bugs (the off-ledger invoice modal). Do not add parallel creators; `quick-add` must never import `PartyDrawer`/`NewItemDrawer` back (cycle).
- **A mirrored (QuickBooks/Xero) record is not posted locally**; posting it again double counts. Derived state (`invoices.paid`) has one writer. (lib/accounting/documents.ts)
- **`PostDocInput.locationId` is a physical stock location; GL class/location are `classId`/`locationId` on lines and `controlClassId`/`controlLocationId` on the header.** Do not reuse the name. (lib/accounting/documents.ts)
- **Edits to PO/Bill-from-receipt and reversal were removed on purpose**: there is no user-facing Reverse; Edit/Delete are gated on settlement links. (lib/accounting/documents.ts `hasSettlementLink`)
- **After fixing shared logic, grep for a second copy.** Data Studio had two independent commit paths and only one got the fix. Use `commitOneDoc`. (lib/batch/commit-one.ts)

## Rules the system enforces
- Guarded patterns fail the build: view GROUP BY, native dialogs, UTC date slicing, hand-rounded money/quantities, private Drawer/Modal copies, migration shape (tests/architecture.test.ts, tests/no-native-dialogs.test.ts).
- Every real page and API route must be owned or allowlisted for module gating (tests/module-gating.test.ts).
- `lib/mcp/route-manifest.ts` and `docs/bible/generated/**` are generated and must be current: `npm run mcp:manifest`, `npm run bible:generate` (tests/mcp-manifest.test.ts, tests/bible-fresh.test.ts).

## What it reads and writes
Not applicable: this is guidance.

## Screens and routes
Not applicable. See chapter 74 for screens.

## Ask the user when…
- A developer asks "is this safe to migrate": ask which database (`db:whoami`) and whether it has run on a branch first.
- A number differs between two reports: ask the as-at date, currency and whether synced (provider) or native data is meant.

## Never do / the system refuses
- Never run destructive SQL or a migration against production on a guess; test on a Neon branch.
- Never claim a change works from `tsc` alone for anything touching the database, dates or money.

## Known gaps, not built
- `user_organisations.user_id`/`org_id` are NOT NULL in schema but nullable in production (no bad data today).
- `apItems.unitCost`/`unitPrice` are still `real()` floats holding money.
- No automated test for compensation paths that need a database.

## Discrepancies
- CLAUDE.md says the latest migration is `0153`; it is `0155_data_points_mapping` (db/migrations/meta/_journal.json).
