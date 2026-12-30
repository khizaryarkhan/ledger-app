---
id: tax-currency-and-periods
title: Tax, currency and periods — tax codes, inclusive pricing, FX, fiscal year, book close
modules: [accounting]
code: [lib/accounting/tax-engine.ts, lib/accounting/tax-engine-server.ts, lib/accounting/documents.ts, lib/accounting/fx.ts, lib/accounting/period-close.ts, lib/accounting/report-periods.ts, lib/accounting/opening-balances.ts, lib/accounting/analysis.ts, app/api/accounting/tax-codes, app/api/accounting/tax-components, app/api/accounting/tax-agencies, app/api/period-close]
---
# Tax, currency and periods

## What this is
Three groups of rules that decide whether a document posts and what number it carries: how sales tax / VAT is worked out, how foreign-currency amounts are converted to the home currency the ledger is kept in, and how time is divided (fiscal year, closed periods). An agent that enters documents must know which tax method the org uses, which currency the party is locked to, and whether the date is already closed.

## Vocabulary
- **Tax rate** (`ap_tax_rates`): a flat percentage with a name. The original method; used by every existing document and by QuickBooks/Xero-synced orgs. Referenced on lines as `taxRateId`.
- **Tax code** (`tax_codes`): the native tax engine's choice, e.g. "Standard 23%" or "Reverse charge". It has a **treatment** (`standard`, `reduced`, `zero_rated`, `exempt`, `out_of_scope`, `reverse_charge`, `export`), a `compound` flag, and ordered **components** (`tax_components`). Referenced on lines as `taxCodeId`.
- **Component**: one named, **dated** rate (`effectiveFrom`, optional `effectiveTo`) owned by a **tax agency** (`tax_agencies`, who the tax is remitted to, with a liability account). A rate change is a NEW component row, never an edit, so old documents are never restated.
- **Pricing mode**: `pricing` on a document, `"exclusive"` (default; `amount` is net, tax added) or `"inclusive"` (`amount` already contains tax).
- **Home currency**: `organisations.currency`. **Transaction currency**: the currency of the document. **Exchange rate**: 1 unit of transaction currency = `rate` units of home currency.
- **Fiscal year start month**: `organisations.fiscalYearStartMonth` (1 to 12, default 1).
- **Book close date**: `organisations.bookCloseDate`, the lock: nothing on or before it can be posted, edited or deleted.
- **Notional tax**: what the components would compute for a zero-rated / exempt / reverse-charge line; reported, never posted.

## How it works

### Tax on a document line
1. For each line: if it carries `taxCodeId`, the engine resolves the code's components **as of the document date** (never today) and computes them; otherwise if it carries `taxRateId` the flat rate is looked up in `ap_tax_rates`; otherwise tax is zero.
2. Exclusive pricing: net = amount; tax = net x rate. Inclusive: net is backed out of the amount (gross / (1 + combined rate)); flat-rate tax = amount - net.
3. A tax code with `compound` false computes every component on the same net (combined rate = sum, like CGST + SGST). With `compound` true each component is computed on net plus every earlier component (combined = product of the steps).
4. Treatments `zero_rated`, `exempt`, `out_of_scope`, `export`, `reverse_charge` charge nothing on the document (components zeroed) but still compute a notional amount.
5. Posting: the document's net goes to the revenue/expense/inventory line; tax posts to the **tax account**. With tax codes: one journal line per component, on the component's sales account (sales documents) or purchase account (purchase documents), falling back to the agency's liability account; no account at all is refused by name. With flat rates: one line against the org's Sales Tax Payable control account (subtype `SalesTaxPayable`) for both sales (credit) and purchases (input tax, debit). Sales credits reverse the direction.
6. One document may mix lines on tax codes and lines on plain tax rates: each part posts to its own account and together they equal the total. The printed document is priced by the same function that posted it, so its tax and total match the books, tax codes and tax-inclusive prices included. The invoice for dyeing deliveries (Customer Deliveries, Invoice) has its own Tax choice: as set on each service, no tax, or any tax rate or code, shown with the total before it is created.
7. Rounding: each line's tax is rounded to 2 decimals and components are summed per document (`perLine`). The `perDocument` mode exists in the engine but posting is fixed to per line.
8. The Receivables mirror (`invoices.amount`, `taxAmount`, `total`) and Payables mirror (`ap_bills.subtotal`, `taxTotal`, `total`) are recomputed with the same functions, so mirror and ledger agree.

### Setting tax up
`/accounting/tax-codes` (admin to change, anyone in the org to read) lists agencies, components and codes. Order of creation: agency (name, country, liability account of type Other Current Liability) -> component (rate 0 to 100, dated, sales account of an income type and/or purchase account of an expense type; each optional if the agency has a liability account) -> code (name, treatment, compound, component list in sequence). Deleting a component/agency still referenced is refused. A synced (QuickBooks/Xero) org does not use this screen. Tax rates and tax codes can exist side by side; a line uses one or the other.

### Currency and FX
1. Foreign-currency entry needs `organisations.multicurrencyEnabled`; the document carries `currency` (defaults to home) and `exchangeRate` (must be above 0; ignored when the currency is home).
2. A party's currency is **set once**: while blank any currency is accepted and the first foreign transaction locks it; after that every document for that party must be in that currency or is refused. A customer's currency is left blank until chosen.
3. The ledger stores home amounts in `debit`/`credit` and the foreign amounts and rate in `fxDebit`/`fxCredit`/`currency`/`exchangeRate`. Per-line conversion rounding can leave a cent difference; the largest line on the heavier side is nudged so the entry balances.
4. **Realized FX gain/loss** arises on Payment/BillPayment: each settled invoice/bill clears the control account at its OWN original rate; the difference to the payment's rate is posted as one line to the Exchange Gain or Loss account. Cash over what was allocated converts at the payment's own rate. A foreign invoice can only be settled by a payment in the same currency; combining a foreign settlement with credit applications is refused.
5. **Unrealized exposure** is read-only: `fxExposure` groups foreign lines by account and currency (foreign balance, home carrying value, average rate). No revaluation entry is ever posted automatically; a revaluation is a manual journal with reason `fx_revaluation`. (lib/accounting/fx.ts)
6. Open balances in foreign currency come back with `openFx` (open home amount divided by the original rate).

### Fiscal year and close
- The fiscal year starts on the first of `fiscalYearStartMonth`. Report presets (this month, last month, this/last quarter, this fiscal year to date, last fiscal year, this/last calendar year; as-of: today, end of last month / quarter / fiscal year) are computed from it by pure date arithmetic on `YYYY-MM-DD` strings.
- **Closing a period** (admin only): `POST /api/period-close { action:"close", periodEnd }`. It posts a system `Closing` entry dated `periodEnd` that zeroes every income and expense account's net movement over the period (from the day after the previous close, else the fiscal-year start) and posts the net to the Retained Earnings account (subtype `RetainedEarnings`), records a `period_closes` row (net profit, closing entry) and raises `bookCloseDate` to `periodEnd`. `periodEnd` must be after the current lock; there must be profit or loss to close; a Retained Earnings account must exist.
- **Reopening** (`{ action:"reopen", id }`): lowers the lock to the end of the latest OTHER still-closed period (or clears it), reverses the Closing entry (a `Reversal` entry dated today), marks the close `Reopened`.
- Profit & Loss and the profit-to-close sum leave out `Closing` entries and the reversal of one, so trading figures stay visible; the Balance Sheet and Trial Balance include them.
- Without any close, the Balance Sheet computes "Retained Earnings" (profit of prior fiscal years) and "Profit for the period" (current fiscal year to the report date) live; closed years then sit in the real Retained Earnings account. It cannot double count either way.

## Rules the system enforces
- A line's tax is taken from the DOCUMENT date: a backdated invoice uses the component effective on that date. (lib/accounting/tax-engine-server.ts)
- A tax component's rate must be 0 to 100, dates valid, `effectiveTo` not before `effectiveFrom`; sales account must be an income-type account, purchase account an expense-type account, agency liability account an Other Current Liability. (lib/accounting/tax-engine-server.ts)
- Tax codes, components and agencies can be created or changed only by `company_admin` / `super_admin`. (app/api/accounting/tax-codes/route.ts)
- Inclusive pricing is document-wide and applies to both tax methods the same way. (lib/accounting/documents.ts `withTax`)
- Trade documents (Estimate, PO, SO) support only the flat `taxRateId`, computed exclusive. (lib/accounting/trade-documents.ts)
- A document in a foreign currency is refused when multi-currency is off, when the rate is missing, or when the party is locked to another currency. (lib/accounting/documents.ts)
- A foreign-currency invoice or bill is settled only by a payment in its own currency, and cannot exceed its open balance in that currency. (lib/accounting/documents.ts `settlePayment`)
- Posting or editing on or before `bookCloseDate` is refused, and so are deletes; a depreciation run with any blocked month posts nothing. (lib/ledger.ts, lib/accounting/documents.ts, lib/accounting/fixed-assets-server.ts)
- Closing is admin only and cannot be done twice for a period already covered by the lock. (app/api/period-close/route.ts, lib/accounting/period-close.ts)
- Dates are always plain `YYYY-MM-DD` strings; never convert a date-only value through a Date object or a timezone. Use the viewer's local today (`localToday`) when comparing to document dates, the server's UTC date only for background jobs. (lib/format.ts)
- Money display: at least 2 decimals, up to 6, trailing zeros beyond the second stripped; quantity up to 5 decimals, never padded. The ledger itself stores 2 decimals. (lib/format.ts, CLAUDE.md number-display rule verified in lib/format.ts)

## What it reads and writes
Tax: `tax_agencies`, `tax_components`, `tax_codes`, `tax_code_components`, `ap_tax_rates` (flat rates; synced rows read-only), item defaults (`ap_items.taxRateId` sales, `purchaseTaxRateId` purchase). Currency: `organisations.currency`, `multicurrencyEnabled`, `customers`/`ap_suppliers` currency, `journal_lines` fx columns. Periods: `organisations.fiscalYearStartMonth`, `bookCloseDate`, `period_closes`, `journal_entries` (`Closing`, `Reversal`). See `docs/bible/generated/schema.md`.

## Screens and routes
- Screens: `/accounting/tax-codes`, `/accounting/[list]` (tax rates, classes, locations, cost centres), `/accounting/reports/tax-liability`, `/accounting/reports/fx-exposure`, `/settings/financial-year` (fiscal year start month, via `/api/org/settings`, and period close via `/api/period-close`).
- Routes: `GET|POST /api/accounting/tax-codes` (and `[id]`), `/api/accounting/tax-components`, `/api/accounting/tax-agencies`, `GET /api/accounting/tax-liability?from&to`, `GET /api/accounting/fx-exposure?asOf`, `GET|POST /api/period-close`, `GET|POST /api/accounting/[entity]` with entity `tax-rates`.

## Tax liability report
`taxLiability(orgId, from, to)` reads accounts whose subtype is `SalesTaxPayable` and every tax agency's own liability account: opening balance (credits minus debits before `from`), output tax (credits of sales documents in the period), input tax (debits of purchase documents), adjustments (everything else, such as manual journals and payments to the authority), net liability and closing balance. Lines posted to a component's own income or expense account do NOT appear in it. (lib/accounting/analysis.ts)

## Ask the user when
- **Which tax method**: does the org use tax rates or tax codes? Use what the existing documents and item defaults use; do not mix on one document.
- **Prices include tax?** Supplier/customer paper often prints gross: set `pricing: "inclusive"` only when confirmed.
- **Which tax rate** applies to a line when the paper shows none or several; exempt vs zero-rated vs reverse charge.
- **Currency and rate**: which currency, what rate and the rate's date. Never invent a rate. If the party is already locked to a currency, use it.
- **Closed period**: if the date is on or before the close date, ask whether to reopen (admin) or to date the entry after the lock.
- **Fiscal year**: confirm the start month before building a "this fiscal year" figure for the user.

## Never do / the system refuses
- Never edit a tax component's rate to change history; add a new dated component.
- Never post into a closed period, or close/reopen a period, without an explicit instruction and admin rights.
- Never use a foreign currency the party is not locked to, or enable multi-currency, on your own.
- Never put a date through a timezone conversion.

## Known gaps, not built
- Rounding-mode setting per company, reverse-charge wording on PDFs, tax-label localisation, an external tax provider (the interface `TaxProvider` exists but is not wired into posting).
- No automatic FX revaluation or unrealized gain/loss posting; credit-note or overpayment application against a foreign invoice is refused.
- Tax liability report ignores tax posted to a component's own income or expense account (an agency's liability account is included).
- Reopening a period that is not the latest one does not unlock anything: the lock drops only to the latest other closed period's end, so reopen from the latest backwards.
- `closePeriod` does not require `periodEnd` to be a fiscal-year end; it accepts any date after the current lock and labels the entry with the fiscal year containing it.
- Opening stock and the stock accounts follow other rules (see the inventory chapter).

## Discrepancies
- CLAUDE.md says the native engine "is not wired into posting" in its 3a note and later that it is wired; the code **is wired** per line through `taxCodeId` (default behaviour for every document that sends only `taxRateId` is unchanged).
- CLAUDE.md describes the Balance Sheet date for "Retained Earnings" as calendar-year; the code uses the org's fiscal year start month. The code governs.
- The period-presets test file and CLAUDE.md say "Pakistan FY starts July" was hardcoded in the old page; the API now returns `fiscalYearStartMonth` in `meta` and presets use it.
