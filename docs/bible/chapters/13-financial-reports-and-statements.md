---
id: financial-reports-and-statements
title: Financial reports and statements — statements, columns, exports, dashboard, budgets, fixed assets
modules: [accounting]
code: [lib/accounting/financials.ts, lib/accounting/analysis.ts, lib/accounting/report-periods.ts, lib/accounting/ifrs.ts, lib/accounting/dashboard.ts, lib/accounting/budgets.ts, lib/accounting/fixed-assets-server.ts, lib/reports, app/api/financials, app/api/accounting, app/api/print/report]
---
# Financial reports and statements

## What this is
Every figure in the native statements is computed live from `journal_lines`; nothing is stored or cached. This chapter lists each statement and report, how columns and comparisons work, how a report is exported, and two related features that read the ledger: budgets and fixed assets. A report answers only for an org whose books are native (chapter 10).

## Vocabulary
- **Statement**: Trial Balance, Profit & Loss, Balance Sheet, Comprehensive Income, Changes in Equity (plus General Ledger as the line-level view).
- **Period statement** (a from/to range): P&L, Comprehensive Income, Changes in Equity. **Point-in-time** (an as-at date): Trial Balance, Balance Sheet.
- **Column mode**: `columns` = `total` (default), `month`, `quarter`, `year`, `class`, `location`. **Compare to**: `none`, `previous_period`, `previous_year`.
- **Export model**: a plain data structure built from the data already on screen (title, entity, currency, period line, sections of columns and rows) that is written to Excel, PDF or Print.
- **Saved view**: a user's stored report settings (never figures).

## How it works

### The statements
`GET /api/financials?statement=...` with `from`, `to` or `asOf`. Statements: `trial-balance`, `profit-loss`, `balance-sheet`, `comprehensive-income`, `changes-in-equity`, `general-ledger`.
- Each account is placed by its type (chapter 10 taxonomy): Revenue; Cost of Sales; Other Income; Operating Expenses; Finance Costs (Other Expense); assets split current / non-current; liabilities current / non-current; equity.
- **Profit & Loss** sections: Revenue, Cost of Sales, gross profit, Other income, Operating expenses, Finance costs, profit before tax, taxation, net profit. Closing entries are left out so trading figures are never wiped by a year-end close.
- **Balance Sheet**: assets, liabilities (Provisions shown on their own line but included in the liabilities total), equity. Current-year profit appears as "Profit for the period" and profit of earlier fiscal years as a computed "Retained Earnings" line until a Closing entry moves it into the real account. It reports `balanced` when assets equal liabilities plus equity within 0.01.
- **Trial Balance**: net balance per account as debit or credit, `balanced` within 0.01. Includes Closing entries.
- **Comprehensive Income**: net profit plus movement on OCI reserve accounts (subtypes Revaluation Surplus, Foreign Currency Translation Reserve, Fair Value Reserve). Today nothing posts to those automatically, so the OCI section is normally zero.
- **Changes in Equity** (needs both `from` and `to`): four rows (share capital and premium; retained earnings with the period profit added to its movement; other reserves; distributions such as drawings and dividends), each opening, movement, closing; its closing total ties to the Balance Sheet equity total. Equity categories come from account subtypes (`lib/accounting/ifrs.ts`); an unknown equity subtype counts as share capital.
- **General Ledger**: per account, opening balance then lines with running balance, filterable by account, customer, supplier (`nameId`) and project; shows foreign amounts. It is the one view available for a synced org.
- Entries counted: status `Posted` and `Reversed` (an original and its reversal net to zero).

### Columns and comparison (P&L and Balance Sheet only)
- `columns=month|quarter|year` tiles the range into sub-periods (clipped at both ends; up to 60 columns). `compareTo` adds a previous-period or previous-year comparison (same-length window directly before, or both ends shifted back one year; for a Balance Sheet, the previous month end or the same date a year earlier).
- `columns=class` or `location` gives one column per Active class/location plus an "Unclassified" column for lines with none. `compareTo` is ignored with these. On a Balance Sheet the profit and retained-earnings lines are NOT split by class/location.
- Trial Balance, Comprehensive Income and Changes in Equity take the period preset only (no columns, no comparison). Default behaviour is unchanged when `columns` and `compareTo` are not sent.
- Drilling into a cell opens the General Ledger scoped to that cell's own dates.
- Group scope: a consolidated request (several orgs) sums per account without name matching; the fiscal-year start month and currency come from the first org.

### Other reports (all native-only except where noted)
- **Aged Receivables / Payables** (`GET /api/accounting/aging?side=receivable|payable&asOf`): open Invoices / Bills as of the date, using the due date (else the document date); buckets Current, 1-30, 31-60, 61-90, 90+ days overdue. Open amount = control amount minus `payment` and `credit` links.
- **Tax Liability** (`/api/accounting/tax-liability`): see chapter 12.
- **Cash Flow** (`/api/accounting/cash-flow`): indirect method; cash is accounts of type Bank; operating = receivables, payables, other current assets/liabilities, credit cards, plus net income; investing = fixed and other assets; financing = long-term liabilities and equity; it reports whether it reconciles to the cash movement.
- **FX Exposure** (`/api/accounting/fx-exposure`): chapter 12.
- **Credits & Adjustments** (`/api/accounting/adjustments?from&to`): credit documents by reason, supplier credits by reason, manual journals by purpose, bill capture lag, edits after posting. It excludes mirrored provider entries; "Not recorded" reasons are shown as such.
- **Budget vs Actual**, **Stock vs GL** and the inventory/trade reports: see below and the inventory chapters.

### Export (Excel, PDF, Print)
- Every report built on the shared report shell offers an Export menu when it supplies an export model. The model is built in the browser from the same data object the screen shows, and is held back while the data is refreshing, failed or fetched with different filters, so a file never mixes a new period label with old figures.
- Excel is written in the browser (real numeric cells; dates as literal `YYYY-MM-DD`, never a Date). Print uses a hidden frame. **PDF** is `POST /api/print/report` (body `{ model, runDate }`): same-origin only, signed-in org member, refused to AI connections, rate-limited (20 a minute per user), at most 3,000 rows and a bounded body size, strings escaped, org name and logo read from the organisation record rather than the request, and the page footer says it is rendered from the on-screen report, not an attested statement. A model larger than the PDF limit must be exported to Excel (limit 50,000 rows, 60 columns, 40 sections).
- `POST /api/print/report/audit` records Excel/Print exports as self-reported audit events.
- **Saved views** (`/api/accounting/report-views`, per user, max 25 per report, same name replaces): store period preset (custom dates only when custom), columns, compare-to and filters, never figures. Offered on the financial statements, General Ledger and Budget vs Actual. A stored value is untrusted and re-validated when applied.

### Accounting dashboard
`GET /api/accounting/dashboard?today=YYYY-MM-DD` (the viewer's local date). Needs attention: documents awaiting approval, bank accounts not reconciled in 30 days, a Suspense balance, goods received not yet billed, A/R or A/P control not agreeing with the subledger. Period: lock date and last year end. Cash per bank account in its own currency; cash due in and out over the next 30 days per currency (overdue shown apart, currencies never added together; receivables from `invoices`, payables from `ap_bills`); this month to date versus the same span of last month (clamped to the same number of days); the top five expense accounts. A synced org gets only approvals and cash in/out.

### Budgets
- `/api/accounting/budgets`: a budget has a name and a calendar year; the name must be unique within the year; `copyFromPriorYear` (with `uplift` percent) seeds it from last year's actual monthly figures (needs native books). Status `active` or `archived`. Deleting a budget deletes its lines.
- Lines are a grid of account x month (1 to 12) with an amount; only Profit & Loss accounts are allowed; a zero amount removes the cell; `PUT /api/accounting/budgets/[id]/lines` replaces the whole grid (cells not sent are removed).
- **Budget vs Actual** (`GET /api/accounting/budget-vs-actual?budgetId&from&to`): actuals per month come from the same `profitAndLoss` function the statement uses. Variance = actual minus budget; income above budget and expense below budget are favourable. Defaults: whole budget year, or year to date for the current year.
- Budget routes require only org membership and module access (no admin check); budget vs actual and prior-year seeding require native books.

### Fixed assets
- `/accounting/fixed-assets`; API `/api/accounting/fixed-assets` (list/create), `[id]` (rename, notes, dispose), `/depreciate`.
- An asset: name, purchase date, cost, salvage value, useful life in whole months (1 to 1200), the asset account (type Fixed Asset), accumulated depreciation account (type Fixed Asset, different from the asset account) and depreciation expense account (type Expense). Cost above zero; salvage not negative and below cost.
- **Straight line, monthly**: (cost - salvage) / life per month, last month takes the remainder; a month counts whole and depreciation starts in the purchase month.
- **Run** (`POST /api/accounting/fixed-assets/depreciate { through: "YYYY-MM" }`, `?preview=1` for a dry run, admin only): posts one `Depreciation` entry per asset-month (Dr expense, Cr accumulated), dated the month end, reference `FA:<assetId>:<YYYY-MM>`, recorded in `fixed_asset_depreciation`. Re-running never double-posts (the entry is found by its reference). If any month in the run falls on or before the book-close date, the whole run is refused. Depreciation entries cannot be deleted.
- **Disposal** (admin): sets status disposed and a disposal date, which must not be before the purchase month nor on/before a month already depreciated. **No gain or loss entry is posted**; the disposal proceeds and the write-off of cost and accumulated depreciation are a manual journal.
- Create, change and dispose are admin only.

## Rules the system enforces
- Summary statements answer HTTP 409 for orgs whose book of record is not native; General Ledger is exempt. (lib/accounting/ledger-authority.ts, app/api/financials/route.ts)
- `changes-in-equity` requires both dates; custom dates must be `YYYY-MM-DD`; column buckets are capped at 60. (app/api/financials/route.ts, lib/accounting/report-periods.ts)
- Statements read ledger lines only (native); a provider report must never be shown as ours. (lib/accounting/financials.ts)
- An account type not in the 15-type taxonomy is logged as an error and treated as a Current Asset on the Balance Sheet; the Cash Flow puts an unknown type in financing. Report that to a person, do not hide it. (lib/accounting/financials.ts, lib/accounting/analysis.ts)
- The PDF export validates the whole model server-side and never trusts the browser's org name or logo. (app/api/print/report/route.ts)
- Budget lines only on P&L accounts, months 1 to 12, amounts rounded to cents. (app/api/accounting/budgets/[id]/lines/route.ts)
- Depreciation account types are validated at create; the run is idempotent and period-lock aware. (lib/accounting/fixed-assets-server.ts)
- The dashboard figures use the same engines as the reports, so the two cannot disagree. (lib/accounting/dashboard.ts)

## What it reads and writes
Reads `journal_entries`, `journal_lines`, `accounts`, `transaction_links` (ageing), `ap_dimensions`, `organisations`, `invoices` and `ap_bills` (dashboard cash in/out), `bank_reconciliations`. Writes: `budgets`, `budget_lines`, `report_views`, `fixed_assets`, `fixed_asset_depreciation` plus `journal_entries`/`journal_lines` (depreciation run), `audit_events` (export audit).

## Screens and routes
Screens: `/accounting/reports` (hub), `/accounting/reports/[statement]`, `/accounting/reports/general-ledger`, `.../aged-receivables`, `.../aged-payables`, `.../cash-flow`, `.../tax-liability`, `.../fx-exposure`, `.../credits-adjustments`, `.../budget-vs-actual`, `/accounting/dashboard`, `/accounting/budgets`, `/accounting/fixed-assets`. Routes as named above.

## Ask the user when
- Which period and basis: dates, fiscal year vs calendar year, and whether they want columns (monthly, by class or location) or a comparison.
- A figure looks wrong: is the org native, are all documents posted, is the period closed, are there unclassified lines. Never explain a gap by guessing.
- Before running depreciation, replace budgets, dispose an asset or export a PDF of sensitive data to a third party: confirm.
- An asset disposal needs the gain/loss journal: ask for the proceeds and accounts.

## Never do / the system refuses
- Never quote a statement for a QuickBooks/Xero org from this ledger; the system returns 409 for the summary statements.
- Never present a PDF export as an audited statement.
- Never run depreciation across a closed month; the whole run is refused.
- Never add currencies together; per-currency totals only.

## Known gaps, not built
- No cash-vs-accrual toggle (declined); no dimension columns for customer, vendor, product or employee; no "customise report" panel (row filters, calculated fields); no scheduled or emailed reports; no shared or default saved views.
- No automatic revaluation or OCI posting; the OCI section is normally empty. No IFRS 9 recycling rules.
- No gain or loss on disposal of a fixed asset; only straight-line depreciation.
- Budgets have no approval, no versions, no admin gate.
- Consolidated statements use the first org's fiscal year and currency and do not translate currencies.
- Cash Flow and Tax Liability reports have no saved views; Print has not been verified in a browser.

## Discrepancies
- CLAUDE.md says report presets rely on a "hardcoded Pakistan FY starts July" in the old page; the API now returns the org's `fiscalYearStartMonth` and presets use it. (lib/accounting/report-periods.ts)
- CLAUDE.md lists Trial Balance as a QBO passthrough for synced orgs (`/reporting/trial-balance`); the native Trial Balance is separate and returns 409 for a synced org.
- CLAUDE.md states the PDF cap as 3,000 rows and Excel without a limit; code limits Excel to 50,000 rows, 60 columns, 40 sections. (lib/reports/export-schema.ts)
- The Balance Sheet computes retained earnings live whether or not a period is closed; CLAUDE.md describes the closing entry as not existing, but `closePeriod` now posts one. Both coexist without double counting.
