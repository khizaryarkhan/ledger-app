# Prime Accountax — project guide for Claude Code

> This file is auto-loaded at the start of every Claude Code session in this repo,
> on any machine. Keep it current: when a hard-won gotcha or architectural
> decision emerges, add it here so no session (or teammate) relearns it.

## What this is

**Prime Accountax** (primeaccountax.com) — a multi-tenant SaaS for **accounts
receivable (AR) management & collections**, integrated with **QuickBooks Online
and Xero**. It syncs invoices/customers, automates branded payment reminders,
tracks promises & disputes, and reduces DSO. There's also an **accounts payable
(AP)** side and an in-progress **native accounting** engine (standalone GL, so an
org can run without QBO/Xero).

- **Stack:** Next.js 14 (App Router), TypeScript, Drizzle ORM, Neon Postgres,
  Tailwind, NextAuth, Stripe, Inngest (background jobs), deployed on Vercel.
- **Repo:** `github.com/khizaryarkhan/ledger-app`. Deploys auto on push to `main`.

## Run it

```bash
npm install
npm run dev            # Next dev server
npm run db:generate    # drizzle-kit: generate a migration from schema.ts
npm run db:migrate     # apply migrations (tsx scripts/migrate.ts) — runs on vercel-build too
```

Needs a `.env.local` (DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY, Stripe keys, QBO/
Xero client ids, etc.). **Local DATABASE_URL ≠ production DB** — don't assume data
parity. Some API routes need real keys, so a local `next build` can fail at
page-data collection for those routes even when the code is fine (e.g. an
accounting route needing an Intuit key) — that's an env gap, not a type error.
Verify changes with `npx tsc --noEmit`, which should be clean.

## Tests & CI (2026-09-12)

`npm test` (vitest) and `npm run typecheck` run on every push to `main` and
every PR via `.github/workflows/ci.yml`. Before this the repo had **zero**
automated tests; the suite is deliberately built around the bugs that actually
reached the paying client, not around coverage.

- **Unit tests only — no database, no network.** Every bug that shipped in the
  worst week lived in a pure function. Anything needing a real database belongs
  in `scripts/reconcile-foundation.ts` / `/admin/reconcile`, which run against
  production; CI has no database and a fabricated one proves nothing.
- **CI does NOT run `next build`** — several routes need real Stripe/Intuit
  keys and fail at page-data collection without them (see "Run it"), so a
  build here would go red for an env gap rather than a defect.
- **vitest is pinned to `^2`**: v5's peer range wants `@types/node >=22` and
  this repo pins 20. **`vite-tsconfig-paths` cannot be used** — it's ESM-only
  and can't be `require`d here, so `vitest.config.ts` declares the `@/` alias
  directly. Keep it in step with `tsconfig.json`'s `paths`.
- **To test route logic, extract it — don't import the route.** Route handlers
  pull in `db` and `next/headers`. Two extractions exist as the pattern to
  follow: `lib/portal-response.ts` (`buildPortalSubmission`, and
  `DISPUTE_CATEGORIES` moved here and re-exported from `lib/portal.ts` so
  existing imports are untouched) and `lib/ar-email.ts`'s `appendPayButton`
  (which owns the double-pay-button dedup rule). Both were behaviour-identical
  moves.

## Architecture & conventions

- **Multi-tenant:** every query is org-scoped. Helpers in `lib/api.ts` /
  `lib/billing.ts`: `requireOrg()`, `requirePlatformAdmin()`, `requireSuperAdmin()`
  (DB-revalidated, use for destructive/admin routes — never trust JWT alone).
- **Stripe is the source of truth for billing.** Never hand-edit billing state.
  Card data never touches the app (out of PCI scope).
- **Secrets** (mailbox passwords, OAuth tokens) are encrypted at rest via
  `lib/crypto.ts` (AES-256-GCM, keys from ENCRYPTION_KEY/AUTH_SECRET).
- **Real 1:1 collection emails** send from the admin's own connected mailbox
  (Gmail/Microsoft/SMTP). `support@foodready.ai`-style system mail is only for
  transactional/system messages.
- **Money and quantity display (set 2026-09-21 — REVERSES the old rule).**
  `lib/format.ts` owns both, and nothing may build its own currency formatter;
  `tests/architecture.test.ts` enforces that and was proven against real
  violations.
  - **Money — minimum 2 decimals, up to 6, trailing zeros beyond the 2nd
    stripped.** `100 -> 100.00`, `1234.5 -> 1,234.50`, `1.2345 -> 1.2345`,
    `1.234567 -> 1.234567` (unit costs are `numeric(18,6)`; rounding them to
    cents misstates cost).
  - **Quantity — up to 5 decimals, never padded.** `10 -> 10`, `10.5 -> 10.5`,
    `10.12345 -> 10.12345`. A non-zero value that rounds to zero at 5dp renders
    as `<0.00001` rather than `0` — "no stock" and "a very little stock" are
    different facts.
  - `fmt.num2` is money without the symbol and uses the SAME decimals, so a
    figure does not change shape between a ledger column and a summary card.
  - **The old rule said `fmt.money()` "deliberately rounds to whole numbers for
    scannability".** That was overruled: an accounting product that hides cents
    is not scannable, it is wrong. **Nine independent copies** of the formatter
    existed with `maximumFractionDigits: 0` hard-coded, including the chase
    email a DEBTOR reads — so fixing `lib/format.ts` alone would have corrected
    three surfaces and silently left the rest rounding. They were found by the
    guard, not by looking.
  - **Not changed, deliberately**: `app/portal/**` and `app/api/portal/**` keep
    their own formatters. The customer portal is explicitly out of scope; it
    already shows cents (`maximumFractionDigits: 2`), differing only in that a
    round figure prints `100` rather than `100.00`.
- **Quantity columns are `numeric(_,6)`** (migration `0088`, 2026-09-21 — 28
  columns across 16 tables). They were all `numeric(_,4)`, so once display was
  raised to 5 decimals the database still could not hold a 5th and `10.12345`
  silently became `10.1235` on write. Widened by +2 on BOTH scale and precision
  (`numeric(18,4) -> numeric(20,6)`, `numeric(14,4) -> numeric(16,6)`) so the
  integer range is unchanged and no existing row could be rejected by the ALTER.
  - **Widening the columns achieved nothing on its own.** `round4()` and
    `.toFixed(4)` truncated every quantity in the engines *before* it reached
    the database, and inline `Math.round(q * 1e4) / 1e4` truncated it again on
    the way back out to a report. Both halves had to change together; either one
    alone leaves the user reading a figure the system has already discarded.
  - **`lib/inventory/round.ts` is the vocabulary, and the names carry the
    distinction**: `roundQty` / `nQty` = quantity (6dp), `round4` / `n4` = money
    at `numeric(_,4)` (movement `total_cost`, line `amount`, cached `inv_value`),
    `round6` / `n6` = unit cost or rate at `numeric(_,6)`. `n4` used to serve
    quantities *and* money in `valuation.ts`, which is precisely how the loss
    went unnoticed — never reintroduce one helper for both.
  - **`QTY_EPSILON` (`1e-6`) is the only "is this remainder zero?" threshold.**
    Every such test was a bare `0.0001`, which at 6dp storage closes a PO line
    that still has `0.00005` outstanding. The rule is: if the column cannot tell
    it from zero, it is zero — so the epsilon is tied to the column scale, not
    picked by feel. `reconcile.ts`'s `lot_placement_balances` tolerance moved
    the same way.
  - Scale **6**, not 5: it matches `unit_cost`/`exchange_rate`, which were
    already `numeric(_,6)`, and leaves headroom for UoM conversions that produce
    repeating decimals. **Display stays at 5** — the 6th decimal is for
    arithmetic, not for reading.
  - `tests/architecture.test.ts` guards all three properties (no quantity
    rounded at 4dp, no hand-written `0.0001` against a quantity, no schema
    quantity column below scale 6) and each guard was proven to fail on the real
    defect. `tests/number-display.test.ts` pins the round trip itself.
- GL/ledger columns use `numeric(14,2)` (stored as `.toFixed(2)` strings for
  Drizzle).
- **Theming:** app supports Dark/Light/System via CSS variables. The Tailwind
  palette (stone + accent steps) resolves through `rgb(var(--…))` in
  `tailwind.config.js`; token values live in `app/globals.css` (`:root` = dark,
  `[data-theme="light"]` = light). `ThemeProvider` (set on the app shell only)
  stamps `data-theme`. **Never build Tailwind class names at runtime** (string
  concat/`.replace`) — the scanner only sees literal class strings, so dynamic
  ones silently render unstyled. Use explicit literal ternaries.

- **Entry forms compose from `components/form-kit.tsx`** — the single source
  of truth for field styling (dark). Use `<Field>` (label→control→hint/error),
  `<Section>`, `<SelectField>`/`<CellSelect>` (custom chevron — never rely on the
  native OS `<select>` arrow), and the `control` (raised, for stone-950 panels) /
  `controlInset` (for stone-900 drawer panels) / `cell` / `th` tokens. Don't
  hand-roll input class strings in feature components — that's how the forms
  drifted into inconsistency before. The New Document form + all inventory
  drawers (Receiving/Shipping/Products/BOM/MO) are already on it.

## A form opens in a SIDE DRAWER (2026-09-23)

**Decision: the drawer is the norm, the centred dialog is the exception.**
`components/form-kit.tsx` exports `Drawer` + `DrawerFooter`; import them.

Why, beyond consistency: the list you came from stays visible behind it, a long
form has full height to use, and the primary action is **pinned** under the
scrolling body. That last part is not taste — the Send Invoices dialog shipped
with "Send 228 invoices" below the fold, because the whole box was
`max-h-[90vh] overflow-auto` and the footer scrolled with everything else.

- **Put the primary action in `footer`, never at the end of `children`.** That
  is the entire point of the drawer; a footer inside the scroll area is the
  defect above, rebuilt.
- **`DrawerFooter`** gives the standard Cancel + primary pair, with `err`
  (shown beside the button, where the eye already is), `pendingMsg` (work
  already committed — the only action left is Done), and `extra` (a
  left-aligned secondary action such as Delete, kept away from the primary).
- **The one thing that stays a centred dialog**: a short yes/no confirmation
  with no form in it ("Delete this?"). A three-line confirm in a full-height
  side panel is worse, and none of the drawer's justifications apply to it.
- **`Drawer` was defined SEVEN times** — once each in bom-register,
  resource-list, resource-board, shipping-console, products-register,
  mo-console and receiving-console — before it moved here, and the copies had
  already drifted: `wide` meant `max-w-md` in one file, `max-w-lg` in another
  and `max-w-2xl` in a third, and exactly ONE of the seven had the pinned
  footer. The other six rendered their footer inside the scroll area, so every
  one of those Save buttons could scroll out of reach on a long form. They all
  import the shared one now and all six gained the pin.
- **The sweep is DONE (2026-09-23) — every dialog in the app is now one of two
  shared components.** `components/ui.tsx`'s **`Modal` renders form-kit's
  `Drawer`**; it keeps its name and props only so its ~37 call sites did not
  each need rewriting. `Modal`'s sizes map onto the drawer's, which top out
  narrower on purpose (its old `xl`, max-w-6xl, lands at the drawer's `2xl`,
  max-w-4xl). **`center` is `Modal`'s only opt-out and means exactly one
  thing**: a short yes/no confirmation with no form in it. Roughly 45
  hand-rolled boxes across admin, settings, payables, leads, batch,
  trade-doc-list, board-list and the inventory consoles were converted at the
  same time. `Drawer` also gained `pad` (off when the caller's content brings
  its own padding), `size="2xl"` (for a panel that is genuinely a table) and
  `elevated` (z-[60], for quick-add, which opens from inside the New Document
  form — at the same z-index, DOM order would decide which wins).
- **What is deliberately NOT a drawer**, so don't "fix" these on sight: the two
  command palettes (`global-search.tsx`, admin's `_command-palette.tsx`) belong
  under the cursor; `subscription-gate.tsx` blocks the whole app rather than
  asking anything; two one-line "sent" acknowledgements have no form and no
  title bar; and `new-document-form.tsx` plus `accounting/transactions/[id]`
  are near-full-width document *sheets* (max-w-[1320px]/[1000px]), a different
  shape from a side panel. Each is named in the guards' allowlist with its
  reason — add to that list only with a reason of the same kind.
- `tests/architecture.test.ts` enforces four things: nothing defines a private
  `Drawer`/`DrawerFooter`, the shared one keeps the body as the only scroller,
  **no file builds its own centred dialog**, and **no file builds its own side
  panel**. The last two were the real gap — a private `function Drawer` was
  only the loudest way to get a second implementation; an inline `fixed
  inset-0` overlay was the quiet one, and that is how ~45 of them accumulated.
  All four are proven to fail on a real violation, not merely to pass.
- **Two things to preserve when converting a dialog**, both learned here: a
  submit button moved out of a `<form>` into `footer` needs `form="<id>"` or it
  silently stops submitting and stops honouring `required` (Sage connect); and
  a two-phase dialog (send → sent, import → imported) should resolve `footer`
  to `undefined` once the work is committed, leaving the result panel its own
  Done, rather than a live Send under something already sent.

## Visual-consistency sweep — screens should match the Collections Board (started 2026-10-21)

Client feedback, verbatim in substance: "the app does not feel like a
product — everything is scattered." Rather than a full redesign, the
decision is to adjust **page by page**, matching each screen's chrome to
the app's most-polished, most-used screen: the **Collections Board**
(`app/(app)/board/page.tsx` + `components/board-list.tsx`). Treat the
Board as the reference shell for any work-surface screen (search, filter,
create — not a simple form) that doesn't already match it:

- **Full-height, fixed-header/scrollable-body shell**: `flex flex-col
  h-[calc(100vh-44px)]` (44px = the app shell's own `h-11` top bar,
  `app/(app)/layout.tsx`), header `px-6 py-4 border-b border-stone-800
  bg-stone-950 flex-shrink-0`, content `flex-1 overflow-y-auto px-6 py-4`
  — not a centered, page-scrolling `max-w-* mx-auto` settings layout.
- **Header**: `h1` is `text-xl font-semibold text-white tracking-tight`
  (NOT `font-bold`) naming the actual screen, subtitle `text-sm
  text-stone-400 mt-0.5`.
- **Toolbar controls** are compact (`h-8`, `text-xs`), built from
  `components/form-kit.tsx`'s `control`/`SelectField`, never a
  hand-rolled input class string — form-kit's own doc comment already
  names this exact problem ("the inconsistency everyone can see comes
  from the ~2/3 of components that bypass form-kit"). A binary toggle
  (like the Board's "Show future-dated (N)") is a pill: `h-8 ... rounded-md
  ring-1`, active = `ring-stone-600 bg-stone-700 text-stone-100`, inactive
  = `ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200` —
  not a bare checkbox-and-label.
- **Drawer form fields use `controlInset` (bg-stone-950), never `control`
  (bg-stone-900)** — the Drawer panel itself is `bg-stone-900`
  (`form-kit.tsx`'s `Drawer`), so a field styled with `control` is the
  SAME colour as the panel it sits on and nearly disappears. This is a
  real, previously-shipped bug, not just a style nit — caught while fixing
  the first screen below, so check for it specifically whenever auditing
  another screen's drawer.
- **No breadcrumb back to a parent section once a screen is reached via
  the sidebar** — the sidebar already provides that nav (the Board has no
  "← Receivables" link). Keep a breadcrumb only at a screen's OWN
  standalone settings-page entry point, if it still has one separate from
  the sidebar-driven route.
- **First screen done**: Chart of Accounts / Accounting Setup
  (`app/(app)/settings/accounting/_lists.tsx`'s `AccountingLists` —
  one shared component serving Chart of Accounts, Products & Services,
  Tax Rates, Classes, Locations, Cost Centres and Custom Fields, all
  reached from the Accounting sidebar's Setup group via
  `app/(app)/accounting/[list]/page.tsx`, plus the standalone
  `/settings/accounting` entry point). Fixed exactly the five points
  above. **Not yet done**: every other screen in the app — this is a
  page-by-page sweep, not a one-shot redesign; pick the next screen when
  asked, using this section as the checklist rather than re-deriving the
  Board's pattern from scratch each time.
- **Second screen done (2026-10-22)**: Products & Services
  (`components/products-register.tsx`'s `ProductsRegister`, at
  `/accounting/products`). This one was ALREADY on the shared `ListPage`/
  `ListPageHeader` system (`components/list-view.tsx`) — that system
  already implements this exact shell (confirmed by reading it: same
  `h-[calc(100vh-44px)]`, same header classes, same `h1` size/weight) — so
  there was no shell rewrite needed, only its own page-level toolbar
  controls (the search box and type filter sitting in `ListPageHeader`'s
  children) were hand-rolled and off: they used `controlInset`
  (bg-stone-950) on a bg-stone-950 header — the SAME invisible-control bug
  as the Chart of Accounts drawer, just on a page toolbar instead of a
  drawer — and the type filter was a raw `<select>`, missing the custom
  chevron. Fixed to `control` + `SelectField`, compact `h-8`/`text-[12px]`
  sizing matching the Board's own toolbar. **Any OTHER screen already built
  on `ListPage`/`ListPageHeader`** (grep for the import) likely only needs
  this same narrow toolbar-control check, not a shell rewrite — check that
  first before assuming every screen needs Chart of Accounts' full treatment.
- **Third surface done (2026-10-22): the whole Accounting Reports section.**
  Prompted by: "The reports are not competent enough" + "All reports pages
  should follow the theme we use in the Collection Board." Unlike the first
  two screens, this wasn't one page — every report under `/accounting/
  reports/*` rendered inside a centered, page-scrolling `p-6 max-w-5xl`/
  `max-w-3xl` div (the exact anti-pattern this sweep exists to fix), because
  nearly all of them (Aging, Tax Liability, Stock Valuation/Status, Stock vs
  GL, all Purchasing/Sales reports, Lot Traceability, Subcontractor Yield,
  Delivery Risk — 14 report pages in total) share ONE component,
  `components/ui.tsx`'s `ReportShell`. Fixing `ReportShell` once — full-height
  `flex flex-col h-[calc(100vh-44px)]` shell, fixed `bg-stone-950
  border-b border-stone-800` header (back-link, icon, title, refresh button),
  `flex-1 overflow-y-auto` scrolling body — fixed all 14 at once, the same
  "one shared component, many callers" leverage the `Drawer` consolidation
  used earlier. **Four reports did NOT go through `ReportShell` and needed
  their own fix**: `components/cash-flow-report.tsx` and
  `components/fx-report.tsx` each hand-rolled an exact duplicate of
  `ReportShell`'s old header (now switched to use `ReportShell` itself,
  removing the duplication); `app/(app)/accounting/reports/general-ledger/
  page.tsx` and `app/(app)/accounting/reports/[statement]/page.tsx` (Trial
  Balance/P&L/Balance Sheet/Comprehensive Income/Changes in Equity) hand-rolled
  their own header AND their own filter controls — raw `<select>`s with no
  chevron (the same "never rely on the native OS select arrow" rule
  form-kit's own doc comment states) and a hand-built input class string
  instead of form-kit's `control`/`SelectField` — both switched to
  `ReportShell` + `control`/`SelectField`. The **Reports hub itself**
  (`app/(app)/accounting/reports/page.tsx`) was also the old centered
  pattern with a hand-rolled search input; converted to `ListPage`/
  `ListPageHeader` (the same primitives the Board, Products & Services and
  this shell all now share) with the search box on `controlCompactIcon`.
  **Not done in this pass, flagged as the actual answer to "not competent
  enough" rather than guessed at**: no report (financial statement or
  otherwise) can be exported or printed; the financial statements have no
  comparative-period column (this period vs last); General Ledger/[statement]
  date pickers have no quick-range presets besides "This financial year" on
  the period statements only. These are feature gaps, not styling, and need
  their own scoped pass once prioritised. **The comparative-period and
  quick-preset gaps were closed the same week** — see "QBO-parity reporting
  controls" below.

## Reports are one product: a shared frame (2026-12-19)

Client feedback: "our reports are not like a product... everything has to be consistent." Every report is now built from
`components/report-frame.tsx` (period controls `RangeControls`/`AsAtControls`, `ReportToolbar`, `ReportTitleBlock`,
`ReportSheet`, `CollapseButtons`, `CustomiseButton`, `ColumnsDrawer`, `useStoredColumns`) and the period hooks in
`components/use-report-period.ts` (`useRangePeriod`/`useAsAtPeriod`: presets follow the org's fiscal year; typing a date
switches to Custom). `ReportShell`'s body is a centred `max-w-[1400px]` canvas, and a one-figure-per-line statement uses
`<ReportSheet narrow>` (centred, `max-w-4xl`), so nothing sits against the left edge.

- **Journal, General Ledger and Trial Balance behave the same**: grouped (by transaction / account / account type),
  collapsible, sortable headers, a "Total for …" row per group and a grand total, and the QuickBooks-style **Customise**
  drawer (Reorder / More columns). The chosen columns are kept per browser (`localStorage`, re-checked on load) and are
  exactly the columns of the Excel/PDF/Print export. Rules are pure and shared: `lib/reports/columns.ts` (key ops) plus one
  registry per report (`journal-report.ts`, `gl-report.ts`, `tb-report.ts`) and a builder in `lib/reports/builders/`.
- The General Ledger API now also returns each line's class, location, cost centre, customer and project names, so those
  are offered as columns. Trial Balance moved out of `reports/[statement]` into its own `reports/trial-balance` page.
- **Not yet on the frame** (still centred through `ReportShell`, but with their own controls and no Customise): Aged
  Receivables/Payables use the shared As-at control only; Budget vs Actual, Credits & Adjustments, FX, Stock and the
  other Supply Chain reports keep their own toolbars. P&L, Balance Sheet, Comprehensive Income and Changes in Equity have
  the shared period controls and sheet but no Customise panel. `tests/report-consistency.test.ts` guards what is converted.

## Report export: Excel, PDF, Print from one model (Phase 0–1, 2026-11-25)

Prompted by "is our reporting better than Crystal Reports?": the honest gap was that no report could be exported or printed.
`ReportShell` (`components/ui.tsx`) now shows an **Export** menu (Excel / PDF / Print) whenever a report passes it an
`exportModel`; a report that passes nothing shows no menu. **Done (Phase 1)**: Trial Balance, P&L, Balance Sheet,
Comprehensive Income, Changes in Equity (single and multi-column), General Ledger, Aged Receivables/Payables, Cash Flow,
Budget vs Actual. **Phase 2 (2026-11-25) added every other report on the shared shell**: Sales Tax Liability, FX Exposure,
Stock vs GL, Credits & Adjustments, Item Ledger (builders in `lib/reports/builders/`), the six purchasing/sales lists
(`trade-shared.ts` is the common shape), Stock Valuation/Status, Delivery Risk, Delivery Performance, Subcontractor Yield,
Production Performance (exports the tab shown), Lot Traceability (`ops-common.ts`). Each has its own test file
(`tests/report-export-finance|trade|ops.test.ts`). **Phase 3 (2026-11-25) added the Resources reports**: Team reports (Project and Employee tabs, whichever is shown) and My hours,
through `resource-report-shell.tsx`'s own `ReportShell` (optional `exportModel`, same rule as the finance shell) and builders in
`lib/reports/builders/resources.ts` (`tests/report-export-resources.test.ts`). **Cost is a column only when the API said
`canSeeCost`** (the pay rate is admin-only; a test proves it never reaches the file otherwise). Team reports are held back unless the
rows were fetched for the period selected now (`key`). An expanded-on-click list is exported expanded (each person's weeks, each
project's people); My hours exports approved hours per week with pending/draft in their own columns. This replaced the old
Excel-only button on Team reports. **In the employee portal PDF is hidden** (`pdf={false}`): `/api/print/report` is refused to the
employee role by `requireOrg()`, and the Excel/Print audit ping fails quietly for the same reason, so portal exports are not in the
audit log. **Phase 4 (2026-11-25) added the employee dashboard** (`buildDashboardModel`: one section per card, empty cards left out; held back unless fetched for the selected weeks-back window; PDF hidden in the portal like My hours; tsc and 2,048 tests only, not exercised live). **Phase 5 (2026-11-25) added saved views** (migration `0151`, table `report_views`; `GET/POST/DELETE /api/accounting/report-views`; `components/saved-views-menu.tsx`; rules in `lib/reports/saved-views.ts`). A view is PERSONAL (every query scoped to org AND user), stores SETTINGS only (period preset, custom dates only when preset is custom, columns, compare-to), never figures; same name = replace; 25 per report. **A stored value is untrusted**: the page re-checks it with `pickOption`/`pickDate` before applying, so a preset removed later falls back to a default. Wired into the financial statements (`reportKey` = `statement:<slug>`), General Ledger (`general-ledger`: the account/customer/supplier/project filters and foreign-currency switch, NOT the dates, since an absolute date goes stale; a stored id is applied only if still in the loaded list) and Budget vs Actual (`budget-vs-actual`: budget, month range, by-month) (Phase 6, 2026-11-25). Aged Receivables/Payables, Cash Flow and Sales Tax Liability have only a single date, so a saved view would hold nothing worth keeping and they have no menu. Any other report adopts it by passing its own key, current settings and an apply handler. Not built: shared/org-wide views, a default view per report, column/row customisation (the real "Customize panel": Active/non-zero rows, filters by account/customer/class), scheduled or emailed reports. Migration 0151 not yet verified with `db:verify` against production; not clicked through in a browser. Phase 3 was
verified by tsc, 2,045 tests and nothing else: not exercised on production or in a browser. **Known screen-vs-file differences**:
cards become one table (Delivery Risk), a click-to-expand list is exported expanded (Job Work Yield), a quantity+unit cell is split
in two (Stock), charts become value tables (Production Performance), FX rates use the "qty" kind (5dp) because there is no rate kind.
**Every one of these reports holds its model back unless the data on screen was fetched with the selection now showing.**

- **One pure model, built from the SAME data object the screen renders.** `lib/reports/export-model.ts` is the shape;
  `lib/reports/builders/*` mirror each screen's display rules (a line netting to zero is hidden; a multi-column zero cell
  is blank; totals are the response's own figures). To add a report: write a builder, `useMemo` it in the page, pass
  `exportModel`. **Hold the model back (return null) while the report is refreshing, failed, or was fetched with different
  filters** — a review found Cash Flow and Aging could export the NEW period label over the OLD figures.
- **Writers**: `export-excel.ts` (exceljs, dynamic import; real numeric cells, number format `#,##0.00####` = min 2dp, up to 6;
  values not formulas, so the sheet cannot drift from the screen), `export-html.ts` (pure; used by Print in a hidden iframe AND
  by the PDF), `export-pdf.ts` (server-only; goes through the one engine `lib/pdf/render-html.ts`).
- **Dates are never a `Date`.** Cells carry the literal `YYYY-MM-DD`; Excel gets a day serial computed from its parts; the run
  date is the viewer's `localToday()`, sent by the browser — the PDF route REQUIRES it rather than using the UTC server clock.
  A test fails if anything in `lib/reports` builds a Date or reads the clock.
- **`POST /api/print/report`** takes the model from the browser, so it is untrusted: zod-validated (`export-schema.ts`, ≤3,000
  rows), size-bounded by declared and real bytes, every string HTML-escaped, org name/logo read from the organisation record
  (never the body), rate-limited, same-origin only, refused to AI connections (and in `REFUSED_PATHS`). The PDF footer says it
  is rendered from the on-screen report, not an attested statement; the audit row carries a sha256 of the submitted model.
  Excel and Print run in the browser, so `POST /api/print/report/audit` records them — marked `selfReported`, because a user can
  skip or falsify it.
- **Known and accepted, not fixed**: the org logo is fetched by Chromium when it is an `https` URL (an org admin controls it,
  so a blind request or a slow host is possible; a `data:` logo avoids it); there is no cap on simultaneous renders beyond the
  per-user rate limit; a failed audit write does not fail an export; a builder that throws on an unexpected response just leaves
  the Export menu disabled with no message. Budget vs Actual's red "unfavourable" cue travels as per-cell `flags`.
- **Verified**: tsc clean, 2,039 tests, and a PDF rendered through the real engine locally (text content checked: figures, escaping,
  hidden zero line, blank zero cells, page footer). **Verified live on production (2026-11-25, Test Organization)**: the Export
  menu appears and the real Excel export produces a valid xlsx on EVERY Phase 1 report tried (P&L, General Ledger, Aged Receivables,
  Cash Flow, Balance Sheet) and all 18 Phase 2 reports; the PDF route works through Vercel's Chromium (P&L and Lot Traceability).
  Method: patch the anchor click to capture the blob, so nothing is saved. **Not verified**: Print (opens a browser dialog); Budget
  vs Actual and the remaining statements live; the CONTENT of the live files and any PDF's visual layout (only sizes and file
  signatures were checked live; the screenshot tool timed out on a background tab); orgs other than the Test Organization.

## QBO-parity reporting controls — Phase 1: period presets, columns, compare-to (2026-10-22)

Prompted directly against a live QBO report builder (screenshots of its
Report period / Display columns by / Compare to / Customize controls), with
an explicit brief: "We have to make much better than QBO — but minimum is
QBO... visually a bit different but all functionality has to be the same."
Confirmed scope via AskUserQuestion before building: Phase 1 =
"Period shortcuts + time-bucket columns + Compare-to", applied to all five
financial statements (`app/(app)/accounting/reports/[statement]/page.tsx`).

- **`lib/accounting/report-periods.ts`** (new, pure, no `db` import — same
  client-safe split as `account-roles.ts`/`modules.ts`) is the whole date-math
  layer: fiscal-year-aware range presets (This/Last month, This/Last quarter,
  This fiscal year to date, Last fiscal year, This/Last calendar year),
  as-of presets for point-in-time statements (Today, End of last month/
  quarter/fiscal year), "Display columns by" bucket-splitting (tile a
  `[from,to]` window into Month/Quarter/Year sub-ranges, clipped at both
  ends — a quarter starting mid-range is NOT padded out to its full quarter),
  and Compare-to period derivation (Previous period = same-length window
  immediately before with no overlap; Previous year = both ends shifted back
  exactly one year). 19 tests in `tests/report-periods.test.ts`, including
  the FY-wrap, December→January, and Q1→Q4-prior-year edge cases.
  **Month-label generation deliberately avoids `new Date(...)
  .toLocaleDateString()`** — not just as a style choice: it tripped
  `tests/architecture.test.ts`'s "nothing pins a date string to UTC midnight
  and then formats it locally" guard on the first run (the guard flags the
  literal pattern regardless of an explicit `timeZone: "UTC"` override, which
  would in fact have been safe here) — fixed by building the `"Jul 2026"`-style
  label from a plain month-abbreviation array instead, which is both
  guard-clean and locale-independent.
- **`lib/accounting/financials.ts` gained two wrapper functions**,
  `multiPeriodProfitAndLoss` and `multiAsOfBalanceSheet` — each calls the
  EXISTING, completely unchanged `profitAndLoss`/`balanceSheet` once per
  column (sub-period or compare-period) and zips the per-account lines
  together by `accountId` (falling back to name for a synthetic line like
  "Profit for the period", which carries `accountId: null`). Every existing
  caller of `profitAndLoss`/`balanceSheet` — Cash Flow, reconcile, every
  existing test — is untouched regardless of whether the new wrappers are
  ever invoked, because neither single-period function's signature or body
  changed at all.
- **`GET /api/financials`** gained two optional query params, `columns`
  (`total|month|quarter|year`) and `compareTo` (`none|previous_period|
  previous_year`), read only by the `profit-loss` and `balance-sheet`
  branches. **Left at their defaults, the response is byte-identical to
  before this change** — no `table` key is added — so `general-ledger` and
  every other branch, and any caller that doesn't yet know these params
  exist, are unaffected. `meta` also gained `fiscalYearStartMonth`, read by
  the client to compute fiscal-year presets correctly instead of the page's
  old hardcoded "Pakistan FY starts July" assumption.
- **The report page**: a "Report period" preset dropdown (range presets for
  Profit & Loss/Comprehensive Income/Changes in Equity, as-of presets for
  Trial Balance/Balance Sheet) replaces the old bare date inputs as the
  default; picking "Custom" reveals the raw From/To (or As at) fields exactly
  as before. Profit & Loss and Balance Sheet additionally get "Display
  columns by" and "Compare to" dropdowns. When more than one column results,
  the page switches from the single-column, centred "the way a CA presents
  it" statement view to a new wide, horizontally-scrollable multi-column
  table (`MultiProfitLoss`/`MultiBalanceSheet`) — drilling into a cell still
  opens the General Ledger scoped to THAT column's own date window, not the
  primary period's.
- **Scope deliberately narrower than all five statements getting the full
  engine**: Trial Balance, Comprehensive Income and Changes in Equity get the
  period-preset dropdown only, not Display-columns-by/Compare-to, for
  structural reasons rather than by omission — Trial Balance already shows
  both debit AND credit per line (doubling to per-column debit/credit pairs
  is a materially different table shape), and Changes in Equity already
  shows opening/movement/closing in one row per category (adding more
  columns on top of three already-wide columns doesn't fit the same way
  Profit & Loss/Balance Sheet's single-figure-per-line shape does).
- **Not built in this pass — the rest of the QBO screenshot brief** (Class/
  Location dimension columns were built the next day — see "Phase 1b" below):
  "Display columns by" DIMENSION breakdown for Customer/Vendor/Product/
  Employee (only Class/Location were requested and built), the full
  "Customize" side panel (filters by account/customer/vendor/product/class,
  Active/All/Non-zero row and column visibility, calculated fields, number
  format, editable section titles), export/print, and a Cash vs Accrual
  accounting-method toggle (explicitly declined by the client: "Accounting
  Method (Not Required)"). Each is its own scoped phase, same pattern as the
  sales-document refactor's Phase 1/2/3a/3b/3c staging above.

## QBO-parity reporting controls — Phase 1b: Display columns by Class/Location (2026-10-23)

Prompted the day after Phase 1, alongside a real bug report: "I AM NOT ABLE
TO EDIT CLASSES or LOCATIONS... Unrecognized key(s) in object: 'parentId'" —
plus "these things has to be appear on every forms - if a user has enabled
them... any unclassified transaction would appear as unclassified column."
Confirmed scope via AskUserQuestion: fix the Deposit gap now, dimension
columns next, Custom Fields (see below) deferred.

- **The `parentId` bug, fixed**: `_lists.tsx`'s `openEdit()` spreads the
  whole row (`{...r}`) into form state regardless of tab, so `form` always
  carries `parentId` — but Classes/Locations/Cost Centres/Custom Fields (all
  the `apDimensions`/"dimensions" entity) have no parent-picker UI at all,
  and `app/api/accounting/[entity]/[id]/route.ts`'s `"dimensions"` PATCH
  schema is `.strict()` with no `parentId` field. Every dimension edit — not
  just ones with a parent — 400'd. `apDimensions.parentId` DOES exist in the
  schema (a real column, set only by a QBO/Xero sync for a genuine
  sub-class/sub-location); there's just no UI to edit it locally, so `save()`
  now strips it from the payload for every tab except `"accounts"` (which has
  a real parent-account picker and already handled this correctly).
- **The Deposit gap, fixed**: `new-document-form.tsx`'s `showDims` (whether
  Class/Location columns render on the line table) was gated on
  `cfg.mode === "lineItems"` only — excluding Bank Deposit (`mode:
  "deposit"`) even though Deposit's "Sources" section renders through the
  EXACT SAME shared line table (confirmed by reading the JSX: one `<Section>`
  covers both modes). The backend (`lib/accounting/documents.ts`'s
  `lineCommon()`) already reads `classId`/`locationId` generically off every
  line regardless of document type, so this was a pure frontend display
  gap — fixed by widening `showDims` to `cfg.mode === "lineItems" ||
  cfg.mode === "deposit"`. Every OTHER document type already showed these
  columns correctly (gated on "the org has at least one Class/Location at
  all," matching the new reports work below); Payment/BillPayment (no line
  table, just an allocation list) and Transfer (two bare accounts, no lines)
  genuinely have nowhere to put a per-line dimension and are unaffected.
- **"Display columns by" now also offers Class and Location** on Profit &
  Loss and Balance Sheet (only when the org actually has at least one Active
  Class/Location — fetched once from `GET /api/accounting/dimensions`, same
  gate the New Document form itself uses). Picking one produces one column
  per Class/Location value **plus a synthetic "Unclassified" column** for
  every line with that dimension left blank — never silently dropped or
  folded into a value that was never chosen.
  - **`lib/accounting/financials.ts`**: `balances()` gained an optional
    `dim?: DimFilter` (`{ column: "classId"|"locationId"; value: string |
    null }`, `value: null` meaning "this line has no value for this
    dimension at all" via `isNull()`, not `eq()`) — threaded through
    `profitAndLoss`/`balanceSheet` as a new, optional trailing parameter, so
    every existing call site (both signatures were already being called
    with 2–3 positional args everywhere in this codebase) is unaffected.
    `multiDimensionProfitAndLoss`/`multiDimensionBalanceSheet` enumerate the
    org's Active dimension rows, call the single-column function once per
    value **plus once more for `value: null`** (Unclassified), and reuse the
    exact same `assemblePL`/`assembleBS` shape-builders the time-bucket
    columns (Phase 1) already use — extracted from
    `multiPeriodProfitAndLoss`/`multiAsOfBalanceSheet` into shared helpers
    for this reuse, with zero behaviour change to either.
  - **Balance Sheet's Retained Earnings / "Profit for the period" lines are
    deliberately NOT dimension-filtered** — equity movements don't carry a
    class/location in practice (confirmed: QBO's own "Balance Sheet by
    Class" has the identical gap), so splitting a single org-wide profit
    figure across every class column would misattribute it. Only the
    ordinary asset/liability/equity account balances are filtered per
    column.
  - **Compare-to and dimension columns don't combine in this pass** — the
    UI hides the "Compare to" control entirely when "Display columns by" is
    Class or Location, rather than silently ignoring a selection (the route
    would ignore it anyway: the `columns === "class" || columns ===
    "location"` branch in `app/api/financials/route.ts` is checked before
    the bucket/compare branch).
  - Multi-org consolidation lists every org's own dimension rows side by
    side with no cross-org name-matching — the same simplification every
    other multi-org figure in this file already makes.

## Class/Location on the CONTROL-account line (A/R, A/P, Bank) — not just the item lines (2026-10-23)

Raised directly: "our Forms have a double entry impact... Our Forms only
showing classes & Location at the item level... how would we do the same for
the debtor (A/R) account?" — followed by the decision: "line level is fine -
but we should be able to classify class & Locations for the AP/AR & Asset
Accounts." Confirmed by reading the posting code: every document was already
(deliberately — see the Phase 1b section above) posting its A/R/A/P/Bank
control line as ONE line with no class/location at all, matching QBO's own
behaviour (QBO's "Balance Sheet by Class" is notorious for lumping A/R, A/P,
Bank and Equity into "Not Specified" for exactly this reason). The decision
here is to go further than QBO: keep per-line Class/Location on the revenue/
expense/item lines exactly as-is, and ADD an explicit, user-chosen
Class/Location for the document's own control line.

- **`PostDocInput` gained `controlClassId?`/`controlLocationId?`** —
  deliberately NOT named `classId`/`locationId` at this level, because
  `PostDocInput.locationId` already exists and means something completely
  different (the PHYSICAL stock/warehouse location for inventory-tracked
  lines, references `stock_locations`) — reusing the name would have been a
  real, silent collision. Header-level, like `projectId`: the control line is
  ONE line, so it can only ever carry one class and one location, set
  explicitly rather than derived from the (possibly multiple, possibly
  differently-classed) revenue/expense lines above it.
- **Wired into every control-line push** in `lib/accounting/documents.ts`:
  `buildSalesPurchaseLines`'s A/R line (Invoice/CreditNote), A/P line (Bill/
  VendorCredit) and Bank line (SalesReceipt/RefundReceipt/Expense);
  `settlePayment`'s bank leg and A/R-or-A/P leg (Payment/BillPayment); both
  legs of a Transfer; and Deposit's aggregate Bank debit line. The realized
  FX gain/loss line (Payment/BillPayment, foreign currency) and the tax
  control line are deliberately left unclassified, matching how the sales
  tax line already isn't classified on sales/purchase documents.
- **A real, separate bug found and fixed in the same pass**: Deposit's
  "Sources" line table already SHOWED a Class/Location picker per line (the
  Phase 1b Deposit fix, previous section) — but `postDocument`'s Deposit
  branch never read `l.classId`/`l.locationId` when building the credit
  lines, so a value picked there was silently discarded on save and never
  reached the ledger. Fixed in the same edit as the control-line wiring.
- **UI**: one Class/Location picker pair in `new-document-form.tsx`'s
  Memo/totals row (`showHeaderDims`, gated on "org has at least one of
  either" — no document-mode restriction, since every document type posts
  SOME control-account line, including Payment/BillPayment/Transfer which
  have no line-item table at all to host a per-line picker). Labelled
  "Class/Location (A/R, A/P & Bank)" with a hint naming what it does and
  does not affect, so it reads as a different control from the per-line
  pickers above it rather than a duplicate of them.

## Products & Services item creation — audited and fixed (2026-10-22)

Prompted by: "can you have a look on the product & service — the way we are
creating items. Are you comfortable with that?" An investigation (not a
report) found one real functional gap and two UX-complexity issues, all
fixed in the same pass as the toolbar restyle above.

- **Real gap: `POST /api/inventory/items` was admin-only, but is now
  reachable from ANY transaction form's "+ Add new item…" quick-add**
  (since the quick-add-consolidation fix earlier this week routed it
  through `NewItemDrawer`, the real drawer, instead of a separate thinner
  form). A non-admin company user can fully create and post an Invoice —
  `/api/documents/*` has NO role check at all — but would 403 trying to
  add one new service line to it, with no explanation. Fixed by removing
  the `company_admin`/`super_admin` gate from item CREATE only; PATCH/
  DELETE in `[id]/route.ts` (editing or deactivating an EXISTING item's
  accounting) stay admin-gated. `prepareItemAccounting` still fully
  validates the result regardless of who created it, so this doesn't
  loosen what can actually be saved, only who can reach the form.
- **`NewItemDrawer` gained a `simple` prop**, passed only from
  `new-document-form.tsx`'s inline quick-add (`initialProductType="Service"
  elevated simple`). When set: the Item Type grid narrows to the three
  untracked kinds (Service/Non-Inventory/Other Charge) — a one-off invoice
  line is never inventory — and the Sourcing Policy toggle (which supplier
  may bill for it) is skipped entirely, since it is never relevant for a
  quick line and would be one more decision in the way of finishing it.
  The full Products & Services page's own "+ New item" button passes
  no `simple` flag and keeps every control.
- **Fixed regardless of `simple`, in BOTH `NewItemDrawer` and
  `EditItemDrawer`**: "Base UoM" and "Min required on-hand qty" now only
  render when the item's kind `tracked` (`lib/inventory/item-kinds.ts`) —
  they are physical-stock concepts with zero meaning for a Service/
  Non-Inventory/Other Charge item, in the full catalog page just as much
  as in quick-add, so this wasn't gated on `simple` at all.

## "Quick-add" inline drawers were silently a SECOND, thinner form (2026-10-21)

Reported directly: clicking "+ Add new customer…" (or "+ Add new item…")
from inside the Invoice/Bill/etc. form did not open the same drawer used to
add a customer from the Customers page — and the user was right to read that
as an integrity question, not a cosmetic one.

- **What was actually happening**: `components/quick-add.tsx`'s `QuickAdd`
  carried its OWN stripped-down copies of the customer/supplier form (name,
  email, currency only — no address, payment terms, tax number) and the
  item form (name, income account, price, tax only — no item kind, no trade
  flags, no posting group), posting to the SAME endpoints
  (`/api/parties/customers|suppliers`, `/api/accounting/items`) as the real
  forms but via a parallel, incomplete field set. The real forms already
  existed: `components/party-drawer.tsx`'s `PartyDrawer` (used from
  `components/party-list.tsx` — Customers/Suppliers/Employees) and
  `components/products-register.tsx`'s `NewItemDrawer` (used from the real
  Products & Services page, `/accounting/products`).
  - **The item side was a real, not just thinner, correctness gap**:
    `/api/accounting/items` (the legacy entity-CRUD route QuickAdd posted to)
    inserts straight into `apItems` with none of the Phase-1 account-mapping
    validation (`prepareItemAccounting` — see the "sales document refactor"
    Phase 1 section above) that `/api/inventory/items` (what `NewItemDrawer`
    posts to) enforces, and leaves the newer `productType`/`canBeSold`/
    `canBePurchased`/`sourcingPolicy` columns at their bare defaults instead
    of the kind-appropriate values the real item-creation path computes. A
    quick-added item was a quietly less-validated, less-complete row in the
    exact same table.
- **The fix is NOT a third drawer** — every caller now renders the one real
  drawer directly for Customer/Supplier and Item, and `QuickAdd` no longer
  accepts `"customer"`/`"supplier"`/`"item"` as a kind at all (its
  `QuickAddKind` union was narrowed to exactly the kinds that have no richer
  drawer elsewhere: Chart of Accounts entries, tax rates, classes,
  locations). Three call sites changed:
  - `components/new-document-form.tsx`'s party/item "+ Add new…" pickers now
    render `<PartyDrawer type="customers"|"suppliers">` / `<NewItemDrawer
    initialProductType="Service">` directly (Service, not the drawer's own
    default FinishedProduct, since an ad-hoc invoice line is almost always a
    service — still fully editable in the drawer).
  - `components/products-register.tsx`'s `SupplierSkuDrawer` (the "+ Add new
    supplier…" while linking a supplier to an item) now renders `PartyDrawer`
    the same way, instead of `QuickAdd kind="supplier"`.
  - Both `PartyDrawer` and `NewItemDrawer` gained an `elevated` prop
    (passed through to form-kit's `Drawer`) — needed only when opened from
    inside the New Document form, which is a full-page document sheet, not a
    drawer itself; without it, the new drawer would share the page's
    ordinary z-50 and DOM order would decide which element wins. `onCreated`
    on both was widened from `() => void` to `(row?: any) => void` so the
    document form can auto-select the freshly created record — their other,
    pre-existing callers (`party-list.tsx`, the Products page's own "+ New
    item" button) ignore the argument and are unaffected.
  - **Avoided a circular import deliberately**: `NewItemDrawer` itself
    renders `QuickAdd` internally for ITS OWN income/expense-account and tax
    quick-adds (kinds `QuickAdd` still handles) — so `QuickAdd` must never
    import `PartyDrawer`/`NewItemDrawer` back. The dependency only runs one
    way: `new-document-form.tsx` → `products-register.tsx` →
    `quick-add.tsx`/`party-drawer.tsx`. Verified with a standalone ESM
    `import()` smoke test (not just `tsc`, which cannot catch a genuine
    module-execution-order cycle) before shipping.
- **Not fixed by this change, and not forgotten**: `QuickAdd`'s remaining
  kinds (Chart of Accounts account, tax rate, class, location) are STILL a
  thinner inline form than their own standalone pages
  (`app/(app)/settings/accounting/_lists.tsx`'s own create drawers — Detail
  type/subtype, parent account, currency for accounts; full tax type for tax
  rates). Left alone deliberately: those are genuinely lightweight,
  low-stakes records to create mid-line-entry (you're picking a GL account
  while typing an invoice line, not managing the Chart of Accounts), unlike
  Customer and Item, which the user specifically flagged and which carry
  real downstream consequences (collections, inventory valuation). Revisit
  if the same complaint is raised about any of these four.

## List pages match the Invoices page (started 2026-10-29)

The Invoices page is the reference list. The TABLE (sort, column filters, chips,
footer totals) was already shared (`components/list-view.tsx`); what only
Invoices had was the chrome around it. That is now shared too:

- **`components/list-chrome.tsx`** — `ListSearch`, `usePeriodFilter` +
  `ListPeriodFilter`, `useRowSelection` + `ListSelectionBar`, `ListExportButton`
  and `exportRowsToExcel`. The export names its own columns, so it can carry
  fields the table does not show.
- **`lib/list-period.ts`** (pure) — the period presets. It was copy-pasted into
  six pages. It compares `YYYY-MM-DD` strings and never builds a `Date` from a
  document's own date ("A date is a date"); an undated row is always kept.
- **Done**: Invoices (refactored onto the shared pieces, same behaviour) and
  `components/trade-doc-list.tsx`, which serves Estimates, Purchase Orders and
  Sales Orders. It gained search, a status filter, a date period, row selection
  with bulk Delete, and Export Excel, and **kept every row action** (Confirm,
  Partial, Convert, Track, PDF, Print, Delete). Its period opens on **All Time** (as Invoices does since 2026-12-23),
  so a default never hides an open order or an unpaid invoice.
- **Payables lists moved too (2026-10-29)**: Bills, Payment Runs, Purchase Orders
  and Supplier Queries use the shared search, period, selection and Export Excel;
  their private `getPeriodRange` copies are gone. Bills keeps its bulk status
  change. Dates compare as `YYYY-MM-DD` strings; Supplier Queries' `createdAt` is
  a real timestamp, so it is read as the viewer's local day (`ymd(new Date(..))`).
  Still carrying its own copy: Receivables `/reports` (different shape — also
  returns the prior period). `tests/list-chrome.test.ts` pins the list.
- **Not yet given the chrome**: Customers, Projects, Suppliers, the Receiving /
  Shipping / Job Work consoles, Journal. Customers, Projects and Suppliers
  already have selection; none of those has Export or a date period.
- Bulk actions are per page, not generic: Invoices has stage change and send
  email; trade documents have Delete. Do not add a bulk action a page's rows do
  not already support one at a time.
- **`app/(app)/estimates/page.tsx` is a legacy list of QuickBooks-synced
  estimates** with no inbound link in code. It is not the same data as the native
  Estimates in Accounting, so it is NOT safe to delete as a duplicate until it is
  known whether any synced org relies on it.

## Accounting sidebar: one workspace for the trade cycle (2026-10-29)

Product owner's layout for the Accounting workspace (`components/sidebar.tsx`'s
`accountingSections`): **Dashboard** first, ungrouped; **Sales** — Customers,
Projects, Estimates, Sales Orders, Shipping, Invoices; **Purchases** — Suppliers,
Purchase Orders, Goods Receipts, Bills, Job Work; **Others** (was "Ledger") —
Journal, Reconcile, Approvals, Accounting Reports; **Setup** (collapsible) now
also holds Opening Balances. "Trial Balance (our ledger)" is no longer a
top-level link — it is one of the statements in Accounting Reports.

- **Module keys, gates and routes are unchanged.** This is navigation only: the
  Supply Chain workspace still exists untouched. Merging the *navigation* does not
  merge the *modules* — `manufacturing` stays the unit that is sold per org and
  gated in `lib/modules.ts`, which is what a future per-user "allowed areas"
  list would intersect with.
- **Each cross-module link shows only when its owner module is on**: Sales Orders,
  Shipping, Purchase Orders, Goods Receipts and Job Work need `manufacturing`;
  Invoices needs `receivables`; Bills needs `payables`. Otherwise the link would
  land on ModuleGate's notice. Sales/Purchase Orders were previously reachable
  only from the Supply Chain nav, so they are not newly shown to orgs without it.
- **Every Accounting link to another module's URL must be in `isSharedEntity`**,
  or clicking it snaps the whole sidebar into the owning workspace (the third
  time this bit: Customers, Stock Status, now `/invoices`, `/payables/bills`,
  `/supply-chain/shipping`, `/supply-chain/receiving`). `tests/accounting-nav.test.ts`
  enforces it and was shown failing on exactly those four before the carve-out.
- **Not verified**: Bills rows open `/payables/bills/[id]`; whether that screen
  opens a native (ledger-posted) bill cleanly was not checked in a browser. The
  Supplier transactions feed once had to link native bills to
  `/accounting/transactions/[id]` for this reason.

## One creation path per record — invoices and customers (2026-10-29)

Reported: the Invoices page's "New invoice" opened a different form from
Create → Invoice, and the same shape turned up for customers. A second form is
never just a cosmetic duplicate: it carries its own fields, its own endpoint and
its own bugs.

- **Invoice**: `/accounting/new/Invoice` → `postDocument` is the only path. The
  legacy `InvoiceModal` inserted straight into `invoices` via `POST /api/invoices`
  with no journal entry — an off-ledger receivable. Modal, `addInvoice` and the
  POST handler are deleted; `/api/invoices` is read-only. The Invoices page
  button just navigates.
- **Customer**: `components/party-drawer.tsx` → `/api/parties/customers` is the
  only form, opened from the Customers list, the customer's Edit, Accounting and
  quick-add. `CustomerModal`, `addCustomer`/`updateCustomer` and
  `POST /api/customers` are deleted (`GET`/`PATCH /api/customers/[id]` stay — the
  detail page's inline edits and Automations use them).
  - Customer-only fields (code, risk rating, status incl. **On Hold**, credit
    limit, payment method, country) live in `lib/party-customer-fields.ts`
    (pure, shared by POST and PATCH) and in the drawer's separate `x` state, so a
    supplier edit can never carry a `status` that re-activates it.
  - **Country is stored as `countryId` (the org's list — what regions and rep
    books group by) AND its name in `country` (what the detail page and printed
    documents read).** The old modal sent `countryId` to a POST schema and a PATCH
    allowlist that both ignored it, so the dropdown never saved. If the org has
    no country list the drawer falls back to free text.
  - **A customer's currency is left blank until chosen.** The server then
    defaults it to home, or — under multi-currency — leaves it to lock on the
    first transaction. Pre-filling home in the browser locked it before the
    customer had transacted. PATCH ignores a blank customer currency
    (`customers.currency` is NOT NULL).
  - **Any org user may create or edit a customer** (collectors add them);
    suppliers and employees stay admin-only, as does DELETE.
- **Project**: one form already (`ProjectModal`), but it offered start / end /
  projected-end dates that the table has no columns for and POST/PATCH discard.
  Removed. Add them back only together with columns and route support.
- `tests/single-invoice-creation-path.test.ts` and
  `tests/single-customer-creation-path.test.ts` pin all of this, each proven to
  fail on the old code. **Do not "fix" the other `InvoiceDrawer`/`CreateInvoice`**:
  shipping-console's is invoice-from-shipments (posts via `invoiceFromShipments`)
  and admin's is a Stripe billing invoice for our own customers.
- **Still open, found not fixed**: `quick-add.tsx` still has thinner Chart of
  Accounts / tax rate / class / location forms (see its own section); and
  customers created from Accounting or the New Document quick-add go through
  `PartyDrawer` without calling `data-provider`'s `refresh()`, so the Customers
  list may not show them until its next load (not verified in a browser).

## Invoice/SalesReceipt/CreditNote/RefundReceipt can now carry a Project (2026-10-21)

Reported alongside the quick-add issue above: the party picker on these
forms had no way to also pick a Project, even though `PostDocInput.projectId`
(`lib/accounting/documents.ts`) already existed, explicitly commented as
"header-level project (matches the form's single picker — never per-line)"
— the backend was built expecting a picker that `new-document-form.tsx`
never actually got.

- **Added**: a "Project" field next to the Customer field, shown only for
  `party === "Customer" && mode === "lineItems" && !trade` (Invoice,
  SalesReceipt, CreditNote, RefundReceipt) — **not** Estimate/SalesOrder,
  whose `trade_documents` table has no `project_id` column at all (a
  separate, larger gap: adding it needs a migration plus wiring into
  `lib/accounting/trade-documents.ts`'s `createTradeDoc`, neither of which
  exists). Showing the field there would have silently discarded the
  selection — worse than not having it.
- **Scoped to the selected customer**: `projects.customerId` is a required
  FK (a project cannot exist without exactly one owning customer, QBO's
  sub-customer/Job model), so the picker fetches `GET /api/projects?
  customerId=<partyId>` whenever the party changes, and is cleared whenever
  the customer changes (in `onParty` AND in the quick-add-created-customer
  path, `onQuickCreated`) — a project selected for Customer A must never
  silently ride along onto Customer B.
- **A second, real bug found and fixed while wiring this through**:
  `projectId` was already read into `journalLines.projectId` by `withTax`'s
  `lineCommon()`, but `bridgeNativeInvoice`'s `common` object — the function
  that mirrors a posted Invoice into the `invoices` table the Collections
  Board actually reads — never included it. Even with the picker wired up,
  a selected project would have posted to the ledger correctly but the
  Board would never have shown it. Fixed by adding `projectId: input.projectId
  ?? null` to that `common` object, the same way `customerId: input.partyId`
  already works there. Only `bridgeNativeInvoice` needed this — SalesReceipt/
  CreditNote/RefundReceipt don't bridge into `invoices` via this function at
  all (only `type === "Invoice"` does), so adding the field to them only
  benefits the General Ledger's own `projectId` dimension on those three,
  not the Board.
- Round-trips correctly on edit: the form's full submit payload (including
  `projectId`) is already stored verbatim as `journalEntries.sourcePayload`
  and replayed by `documentPayload()` on reopen — no changes needed there.

### Superseded the same day: Project folded into the Customer dropdown

The separate "Project" field two paragraphs above shipped, then was
immediately replaced per explicit feedback: "no need for a separate field
for the project — it could come up under the Customer dropdown (as a
tree)… less clicks would make the app liked by users." `partyId`/`projectId`
as two pieces of STATE are unchanged (still exactly what `supportsProject`
gates and what the payload sends) — only the UI collapsed back to one
`<select>`:

- **`allProjects`** (new state) replaces the old per-customer
  `GET /api/projects?customerId=...` fetch-on-select — the WHOLE org's
  project list is fetched once, alongside parties/accounts/items, in the
  same startup `Promise.all` (only when `supportsProject`, so Vendor-side
  forms never fetch it). `projectsByCustomer` (a `useMemo` grouping by
  `customerId`) drives the tree without a round trip per customer clicked.
- **One dropdown, two option shapes.** Each customer renders as its normal
  `<option value={customerId}>`, immediately followed by its own projects as
  indented child options `<option value="project:<id>">    ↳ CODE · Name`.
  A native `<select>` can't nest interactive options under a non-selectable
  group the way a real tree view could — `<optgroup>` labels aren't
  selectable — so the indentation + `↳` glyph on an ordinary, still-flat
  option list is what "as a tree" means here, matching how
  `_lists.tsx`'s nested Chart-of-Accounts TABLE rows already signal depth
  with a `└` prefix instead of real nesting, for the same reason (no real
  nesting primitive to reach for).
- **`onPartyOrProject(raw)`** is the dropdown's one `onChange` handler: a
  `project:<id>` value resolves the project, then calls `onParty(customerId,
  projectId)` — a new SECOND, optional parameter on `onParty` itself, so
  picking a project sets both pieces of state in the one state update that
  already runs for a customer pick, rather than two sequential calls whose
  ordering would have to be reasoned about. Picking a bare customer option
  still calls `onParty(customerId)` with no second argument, which keeps the
  existing "switching customer clears any previously-picked project" rule
  (now the one-argument default inside `onParty`, not a separate effect).
  The dropdown's own `value` is derived (`projectId ? `project:${projectId}`
  : partyId`), so reopening a document that has a project selected shows the
  right indented option selected with no extra wiring.
- **Did not change**: `cfg.party === "Customer" && !cfg.trade && cfg.mode
  === "lineItems"` still gates which document types get this at all —
  Estimate/SalesOrder still don't, for the same `trade_documents`-has-no-
  `project_id`-column reason as before.

## Calculator-in-a-field for Qty/Rate/Amount (2026-10-21)

Reported: "I don't see the purpose of having arrows in the value box" (the
native number-input spin buttons on the New Document form's Rate field) —
"we can have a calculator in these fields, similar to what QBO have."

- **`lib/calc.ts`'s `evalArithmetic(input)`** — a hand-written recursive-
  descent parser (tokenize → parse `+ - * /` with precedence, parentheses,
  unary minus, decimals), deliberately NOT `eval`/`new Function`. It can
  only ever produce a number from a fixed grammar; there is no path from a
  string like `"); fetch(...)"` or `"process.exit(1)"` to anything executing
  — pinned in `tests/calc.test.ts`, including that exact kind of input.
  Returns `null` (never throws) for anything that isn't valid arithmetic,
  including division by zero — the caller's job on `null` is to revert, not
  to crash the field.
- **`components/form-kit.tsx`'s `CalcInput`** — the drop-in replacement for
  `<input type="number">`. Renders `type="text"` / `inputMode="decimal"`,
  which is WHY the spin buttons disappear — they're purely a `type="number"`
  artifact, and a native number input can't even accept `+`/`*` characters
  in the first place, so the calculator feature requires leaving that type
  behind, not just hiding the arrows with CSS. A plain number still commits
  live on every keystroke (`onChange` fires immediately, byte-identical to
  the old behaviour); an expression (anything with an operator or
  parentheses) only evaluates on blur or Enter, so typing `100+5` doesn't
  get fought mid-keystroke — exactly QBO's own timing. The evaluated result
  is rounded to 6dp before being turned back into a string, to avoid handing
  a field `0.30000000000000004` from `0.1+0.2`.
- **Wired into every Qty/Rate/Amount field on `components/new-document-
  form.tsx`** (line-item Qty/Rate/Amount, the account-mode line Amount,
  header Amount/Exchange rate/Amount received, and the payment/credit
  allocation cells) — all eight `type="number"` inputs on that form, so the
  feature (and the arrow removal) is uniform across the whole screen rather
  than present on some fields and not others.
- **Not yet done**: every OTHER numeric field in the app still uses a plain
  `type="number"` input (Receiving/Shipping/BOM/MO/Products drawers, etc.) —
  this pass scoped to the screen the report was about. `CalcInput` is a
  general-purpose form-kit export now, so extending it elsewhere is a
  mechanical swap (`<input type="number" .../>` → `<CalcInput value={...}
  onChange={...} className={...} />`, dropping the now-inert `step`/`min`/
  `max` attributes), not a new feature to design.

## BOM batch unit, SKU-only outputs, packaging substitutes, two-way MO quantities (2026-11-16)

Approved from a prototype walk-through. Migration `0137` (additive `boms.batch_uom`; `batch_size` widened to
`numeric(20,6)` like 0088, because a batch typed in lb/oz converts to many decimals of kg).

- **Batch unit.** Any unit measuring the same thing as the output item's base unit (`lib/inventory/uom.ts`'s
  dimensions: mass, volume, count, length). `boms.batch_size` is STILL stored in the item's BASE unit, so MOs and
  costing read what they always did; `batch_uom` only remembers the unit typed and the API shows it back
  (`lib/inventory/batch-unit.ts`: `batchToBase` / `batchFromBase` / `batchUnitError`). A unit of another
  dimension is refused: there is no honest kg-to-pieces factor. The legacy `PATCH /api/inventory/boms/[id]` speaks
  base units and clears `batch_uom` when it sets a size.
- **No product-first step.** The builder opens straight on the form. Output lines are SKUs only (no quantity): content
  per pack comes from `item_skus.inner_unit_pack_size` when not sent, and the product is the SKUs' item. SKUs of
  DIFFERENT products on one BOM are refused (release 2: MO completion, genealogy and expected stock handle one item per BOM).
- **Packaging substitutes.** Stored in `bom_line_substitutes` keyed by the PACKAGING item, `qty` = a RATIO per one unit
  of the main packaging item (one item can serve several SKUs at different quantities). Every pack line of one item must
  carry the same list (`validateBom`). `snapshotMaterials` plans a substitute as ratio x the main item's planned total
  across all packs; allocation and completion already treat any substitute generically (`substituteOf`).
  Rules: not ingredient and packaging at once when substitutes are set; no overlap either way.
- **MO quantities are two-way** (`lib/inventory/mo-batches.ts`, `ScheduleMoDrawer`): SKU quantities are the truth and
  "# of batches" is derived (fractions allowed). Typing batches scales the quantities in proportion (ratio kept); with
  nothing allocated yet it only warns, no invented split. Part batches and nothing-allocated warn, never block.
  Ingredient cost was ALREADY shared across SKUs by their share of the good base and packaging charged to its own SKU
  (`costCompletion`), so the costing rule needed no change. The BOM is picked by ID or name.
- **A removed output SKU never re-tags its packaging** onto the survivor (`syncPackTags`): the line stays untagged and
  Save is blocked until the user chooses.
- **Not built / not verified**: the UI was typechecked and unit-tested but not clicked through (dev server cannot reach
  Neon). The builder loads every producible item's SKUs in ONE call (`GET /api/inventory/skus`). The MO detail drawer has no UI for editing planned outputs (only capturing actual output, which already takes any pack level or base unit), so the per-SKU unit picker lives on the schedule drawer only. Packaging
  substitutes have no supplier-SKU limits. A packaging item serving two SKUs appears as two material rows on the MO,
  each carrying the same substitute list at the total planned quantity (conservative, pre-existing shape).

## Manufacturing order processing hardened after an audit (2026-11-16)

Migration `0138` (additive): `manufacturing_orders.completing_at` / `completion_pending_at`, `lot_allocations.expiry_reason`.
Product decisions: **the planner chooses the lots** (nothing is pre-selected; the earliest-expiry plan is only a suggestion
applied by an explicit button, and the old hub-wide "Allocate the rest" bulk button is GONE: after a partial run it re-reserved
the FULL planned quantity); an **expired lot** may be allocated only with a reason (`expiry_reason`, audited as `mo_expired_lot_used`
when a run consumes it); under/over consumption and over-production are **warn only**; **cancelling an In Progress order releases
every allocated lot** (ingredients and packaging) and stays allowed with posted partial runs, which are real stock movements and
stay posted; **reopening a Cancelled order that has posted runs is refused**; permissions are unchanged.

- **A completion is claimed before it posts** (`completeMoRun` -> atomic `completing_at`, a 5-minute stale claim may be taken over,
  released only by its own stamp) and **compensates** if a stock write fails after the journal entry posted (reverse the movements,
  delete run and entry, restore allocations / `completed_qty` / status, log loudly). Everything it reads for compensation is read
  BEFORE the entry posts. Pure rules in `lib/inventory/mo-rules.ts` (default consume, date-before-lot, expiry reasons).
- **Default partial-run consume scales PACKAGING by the SKU's good packs this run / remaining** (not the base share), so packaging of
  a SKU that was not made is not scrapped as orphan packaging.
- **Approval path**: staging stores the RESOLVED consume and date and sets `completion_pending_at`, which locks allocations, status
  changes and plan edits and refuses a second completion. Approve claims `Pending -> Approving` atomically; a failed post returns the
  request to Pending and the lock STAYS; once the post succeeded nothing can put it back to Pending (the Approved write is retried and
  a failure is logged, never reverted). A request stuck `Approving` for over 10 minutes can be rejected, which frees the order.
- **Void**: `voidProductionRun` handles a PARTIAL run of an In Progress order (order stays In Progress) and repoints
  `production_run_id` at the latest remaining run; the drawer lists every run with its own Void.
- Allocation: Quarantine is excluded from availability, an over-allocation race is re-checked after the insert, a completion date
  earlier than a consumed lot's received date is refused, expected stock is the REMAINING output (qty minus produced).
- **Not changed / known**: `started_at` is still overwritten on every Released -> InProgress (deliberate); the API's default completion
  date is the UTC date (the UI always sends the local date); any user who may post inventory can still complete, cancel and void.
  The compensation and approval-claim paths have no automated test (they need a database); the happy path was exercised end to end on
  the dev branch (`scripts/_e2e_mo_substitutes.ts`). Not clicked through in a browser.

## EDI foundation: unit codes, ISO countries, GLN, ship-to (2026-11-19/20)

EDI is a product feature for tenants (each connects to its OWN partners), planned in `docs/prd-edi.md`. These are
its Phase 0 foundations; no EDI file is generated yet. Every code list below was READ from a published source, not
recalled, and a value with no exact match is left empty with a reason rather than mapped to the nearest code.

- **Unit codes** (`lib/inventory/uom.ts`): X12 355 and UN/ECE Rec 20 codes for every unit and pack type (package
  types in the Rec 20 "X" form). Gaps are null with a note (X12 keg/sachet/US teaspoon/cup; UN/ECE can of unknown
  shape). `ediUnitCode()` refuses rather than guesses. **`order_uom` no longer stores "inner"/"outer"** for an unnamed
  pack level (`orderUnitFor` stores the generic "pack"); production held none when this changed. Pack types, supplier
  unit, item base unit and PO/SO order units are validated server-side and stored canonical (lowercase).
- **Countries** (`lib/countries.ts`): now all 249 ISO 3166-1 codes (it held 221 while calling itself "full"),
  checked against `tests/fixtures/iso-3166-1.txt` (datahub country-list). `countryCodeFromName` matches an exact name
  or an explicit alias only. Codes sit BESIDE the existing names: `organisations.address_country_code`,
  `parties.country_code`, `countries.iso_code` (the org's own list), `stock_locations.country_code`. A party's code
  resolves in one order (`resolveCountryCode`): explicit pick, then its org-list entry's code, then its name.
- **GLN** (`lib/gs1.ts` `normaliseGln`): 13 digits + GS1 check digit, on org, parties and locations.
- **Locations have a structured delivery address** (`lib/address-fields.ts`, shared rules); the free-text `address`
  stays. **POs carry `ship_to_location_id`** (null = default location); the picker shows only with 2+ active locations.
- `parties.country_code` / `gln` are on `parties`, not the views: the routes write them directly after the view
  write (like `lead_time_days`), and `GET /api/parties/[type]/[id]` reads them from `parties`.
- **Back-fill**: `scripts/_backfill_country_codes.ts` (dry run by default; `--names-only` works before 0139).
  Production dry run: 3,094 of 3,224 party country names match; the other 130 are NOT countries (postcodes,
  "Att: …" lines, counties: address lines synced into the country field) and are listed for a person, never
  guessed. Run with `--commit` on production only after 0139 deploys, and only with the owner's go-ahead.
- **Not built / not verified**: no screen was clicked through in a browser; a saved PO does not show its ship-to
  when reopened (the form never reloaded `salesOrderId` either); the org country list has no screen to edit an
  entry's ISO code (PATCH `/api/countries` exists); customer ship-to addresses, part-number cross-references and
  SSCC are later Phase 0 items.

## EDI gateway: SFTP and AS2 delivery through a thin courier (2026-12-09)

Migration `0153` (additive; **applied to the dev branch only, not production**). The app cannot listen for SFTP or AS2 on
Vercel, so an org's **gateway** (OpenAS2 + SFTPGo on a small VPS, not yet rented or built) carries the files. It is a
courier: partner profiles, control numbers, translation and acknowledgements all stay in the app. Decision on record:
**one VPS for inbound AND outbound** (a fixed IP, one place for credentials, about 18 EUR a month at Hetzner Ashburn/Hillsboro
versus 100 USD a month for Vercel Static IPs, which are outbound-only and shared). Vercel Daemons were considered for the
outbound polling and rejected (beta, production-only, no inbound).

- **Credential**: `edi_gateways`, ONE secret per org per gateway (`Authorization: Bearer egw_…`, 256 random bits). Only its
  SHA-256 and the last four characters are stored; the secret is returned once, by `POST /api/edi/gateways` (admin).
  `lib/edi/gateway-auth.ts` is the pure half, `gateway-server.ts` the db half. **The org is whatever the credential belongs to:
  no route reads an org id from a request.** Revoking one (`DELETE /api/edi/gateways/[id]`) refuses its next call; the `edi`
  module must be on for the org; 1,200 calls a minute per credential. Bearer rather than the HMAC-and-timestamp first
  sketched: TLS carries it, and a replayed inbound file is a duplicate no-op anyway.
- **Routes** (under `/api/public/edi-gateway/`, so no login cookie is needed and the AI connections are already refused):
  `POST inbound {fileName, content}` → `receiveEdiFile` (the same path as a person's upload; a file name is only a label, path
  characters are dropped); `GET outbound?limit=` CLAIMS ready files; `POST outbound/[id] {delivered, detail?}` reports each.
- **Claiming is one `UPDATE … FOR UPDATE SKIP LOCKED`** (neon-http has no transactions), so two gateways polling at once never
  get the same file. A claim never answered goes stale after 10 minutes; a file offered 5 times is left for a person with the
  last reason on it (`delivery_error`). **"Delivered" is refused unless the file was claimed**, and marks it sent exactly as
  "Mark sent" does; a failure releases the claim. Only partners with `transport` sftp or as2, enabled, with a `gateway_ref`.
- **Partner profile**: `transport` is now manual | sftp | as2, and `gatewayRef` names the partner on the gateway (required for
  sftp/as2, forced to null for manual). Passwords, keys and certificates live on the gateway, never in the app.
- **Proven**: `tests/edi-gateway.test.ts` (token, header, transport and source guards) and `scripts/_e2e_edi_gateway.ts`: TWO
  orgs on the dev DB stand in for two trading partners, 31 checks (cross-org claim and report refused, a file addressed to B
  refused through A's credential, race, retry limit, revoke, module switch, a stale failure report ignored), all cleaned up.
  tsc clean, 2,180 tests. A security review found no critical or high issues. **Known and accepted**: a gateway that stalls past
  the 10-minute stale window and is overtaken can still deliver a file the new holder also delivers (use a short delivery
  timeout on the gateway); a file voided after it was claimed can still be delivered; not checked whether a gateway keeps
  working for a suspended or cancelled org.
- **Gateway built and run (2026-12-10)**: `gateway/` holds the courier (`courier/courier.mjs`, pure rules in `lib.mjs`, tested in
  `tests/edi-courier.test.ts`), a Docker setup (SFTPGo + OpenAS2 + courier) and `gateway/README.md`. A Hetzner CX23 in Helsinki
  (EUR 5.99/month, `edi-gateway-test`, 62.238.5.172) runs it under `/opt/gateway`; a test credential exists for the production
  Test Organization. **Proven against production, Test Organization, with FAKE partners**: an SFTP round trip (850 out to a
  partner's SFTP folder, a 997 pushed back through SFTPGo, our 850 marked accepted) and an AS2 loopback round trip through
  OpenAS2's own sample partners (real signing, encryption and MDN). Test records were deleted afterwards.
  - **Next 14 CACHES the database's own `fetch()` calls inside a GET route handler.** The outbound poll returned the same empty
    answer for `?limit=10` for ever while a never-used limit returned the waiting file; a cached credential check would also
    let a revoked credential keep working. All gateway routes now export `fetchCache = "force-no-store"` and `revalidate = 0`
    (pinned in `tests/edi-gateway.test.ts`). Any new polled GET route that reads the database needs the same.
  - OpenAS2 has no published Docker image: build v4.15.0 from its own Dockerfile (README). The courier needs `sentdir` wired into
    both the property and the `<pollerConfigBase>` element, and `<pollerConfig enabled="true"/>` on every sending partnership.
  - **Hardened the same day**: SFTP partners must carry `hostKey` (SHA256 fingerprint) and the courier refuses any other server
    (proven: right key connects, wrong key "Host denied"); AS2 receive is HTTPS through Caddy with a Let's Encrypt certificate
    (the test uses the provider's default hostname; use your own domain in production) and an AS2 message was sent over that
    TLS path; OpenAS2 publishes no port; SSH password login is off. Docker's published ports bypass `ufw`.
  - **AS2 algorithms proven (2026-12-10)**: `encrypt="aes256"` (OpenAS2's spelling; `AES256_CBC` is refused) with SHA-256 signing,
    a 2048-bit RSA certificate (keytool) and an ASYNCHRONOUS receipt returned through Caddy's `/mdn` route to OpenAS2's listener.
    A bind-mounted Caddyfile is not reloaded by `docker compose up -d`: run `caddy reload`, or the `/mdn` route silently does not
    exist and the receipt hangs. The `ACME2048`/`PEER2048` pair stays configured as a self-test.
  - **Monitoring (2026-12-10, migration `0154`, additive)**: the courier posts disk free, certificate days left and backup age to
    `POST /api/public/edi-gateway/status` every 5 minutes; `lib/edi/gateway-health.ts` (pure, tested) judges them and
    `inngest/functions/edi-gateway-watchdog.ts` (every 15 minutes) alerts the organisation's admins by email and a `gateway_problem`
    notification, at most every 6 hours (the notification table is the idempotency record). **Silence is judged by the app** from
    `edi_gateways.last_used_at` (15 minutes), because a dead server cannot report itself. Also alerted: files the courier gave up on.
    Needs `SYSTEM_SMTP_*` in the app's environment for the email. Not verified end to end against production (no alert has fired).
  - **Backups (2026-12-10)**: `gateway/ops/backup.sh` (cron 02:30) archives every volume and the server config, encrypts it (AES-256,
    passphrase in `/root/.gateway-backup-pass`, which must ALSO be kept off the server), reads it back, and only then touches
    `backups/LAST_OK`. `restore.sh` unpacks into a folder and never overwrites live volumes. Restore, tamper and wrong-passphrase
    handling were tested on the server. **No off-site copy is configured yet**: set `OFFSITE_CMD`.
  - **Not built / not verified**: a real partner and certificate exchange with someone else's key, large files, VAN and plain-HTTP/API
    partners (the gateway speaks SFTP and AS2 only), the provisioning job that renders partner config from the database, and a
    screen for credentials and the transport fields (API only).

## EDI: TA1, 999 and an invoice for several POs (2026-11-20)

Migration `0150` (two partial unique indexes, additive; applied to the dev branch only).

- **TA1 (interchange acknowledgement)** and **999 (5010 implementation acknowledgement)**, both ways. A partner can now be set
  to receive our **997, 999 and/or TA1** (three checkboxes in the partner drawer; `docs_out` gains `999` and `TA1`): each is
  made ready to send for every file the partner sends, and a person can make any of them from a received file ("Make our 999 /
  TA1 for this file", `PATCH /api/edi/messages/[id] { action: "ack", docType }`, default 997). `generateAck997` is now a
  wrapper over `generateAck(…, docType)`; one live acknowledgement of each kind per received file is a DATABASE guarantee
  (0147 for the 997, 0150 for the 999 and TA1), proven by two simultaneous calls in `scripts/_e2e_edi_acks.ts`.
  - **Our TA1** (`lib/edi/x12/ack.ts`, `interchangeBare` in envelope.ts): ISA, `TA1` echoing THEIR ISA control number, date and
    time, `A*000`, IEA counting zero groups. **Our 999**: per received group `AK1` (with the group's GS08 version), per set
    `AK2` + `IK5*A`, `AK9`. Everything is accepted, for the same reason as the 997: a file whose counts do not add up is refused
    and never stored, and agreeing with the CONTENT is a business answer, never an acknowledgement. An acknowledgement is
    never acknowledged (997, 999 and TA1 files are all refused).
  - **Reading theirs**: `readInterchange` now reads a TA1 at interchange level (`interchangeAcks`); a TA1 inside a group is just a
    segment of that set. Their TA1 marks the outbound file whose ISA control number it names (status + reason; **a worse answer
    already on the file is never replaced by a better one**, so a late "accepted" TA1 cannot hide a 997 rejection); their 999
    goes through the same path as a 997 (`parse997` also reads `IK5`/`IK3`/`IK4`). One about a file we never sent goes to review.
  - **TA105 note codes are described only where every guide read agrees** (001, 002, 018, 025: Microsoft BizTalk and Logic Apps,
    the CSSC and Indiana Medicaid companion guides); any other code is shown as its number ("see the partner's guide"), never
    guessed. TA104: A accepted, E accepted with errors, anything else rejected.
  - A 999 under version 004010 is allowed but is the 5010 form; the drawer says to use it with 005010.
- **One invoice for several purchase orders** (inbound 810): `invoiceToBillMulti` (`lib/edi/inbound.ts`; `invoiceToBill` is now
  a one-group wrapper, behaviour and messages unchanged). With one PO every line belongs to it (BIG04). With several, each line
  names its own PO (IT1 qualifier `PO`) and its line number is THAT PO's. Each PO is matched to ITS receipts exactly as before
  (the oldest run whose unbilled quantities equal what is invoiced, nothing else unbilled), and the proposal bills all of them
  together on one bill (`billFromReceipts` already takes any receipts of one supplier). Refused, with the reason, and nothing
  proposed for any of them: a line that names no PO, a PO we do not hold for that supplier, a PO with no line, or quantities that
  match no run for ANY of them. A receipt that holds lines of two POs is refused too (its other lines read as unmatched).
  `matchInvoice` returns every PO number joined; the result keeps the FIRST PO's id for the screen's link. **The inbound 856
  already handled several POs** (one expected delivery per order, since 2b), so that half of the gap was not a gap.
- Tests: `tests/edi-acks.test.ts`, `edi-multi-po.test.ts`; `scripts/_e2e_edi_acks.ts` (11 checks on dev, cleaned up); the
  existing 810, 856, 997 and inbound e2e scripts still pass. **Not built / not verified**: nothing clicked through in a browser;
  the multi-PO server load (several POs, receipts) is unit-tested but has no dev-database run, only the single-PO path does;
  no 824 (application advice), no negative 999 (we never store a file we would reject).

## EDI: the listed gaps closed before testing (2026-11-20)

Migrations `0148` (`edi_partners.tax_type`) and `0149` (`sales_shipments.carrier_scac`), both additive; applied to the dev branch only.

- **Old invoices can be sent by EDI**: `scripts/backfill-invoice-line-links.ts` (dry run by default, `--commit`) rebuilds the
  line-level `shipment_invoice` links for invoices made from shipments before they were kept. Rule in
  `lib/inventory/invoice-link-backfill.ts`: ONLY provable cases: the invoice is the only one that billed those shipments, every
  shipment line is fully invoiced, and qty x sale rate adds up to the invoice net to the cent. Anything else is listed with its
  reason and left alone (splitting a quantity between invoices would be a guess). Dry run on dev: 3 rebuildable, 0 left. **Not run
  against production.**
- **Customer part numbers in bulk**: "Import their part numbers" in the customer drawer (edit mode) -> `POST
  /api/inventory/customer-part-numbers/bulk { customerId, text, commit? }`. One line per item: "our item name or SKU code, their
  part number[, level]" (tab, semicolon or comma; header row skipped). Preview first, then save the matched lines. An item is matched
  by exact name (case and spacing ignored), a SKU by code or name; none or more than one match is an error for THAT line, never a
  guess. A pack level needs a SKU. Saving goes through `setCustomerPartNumber`, so every existing rule still applies per line.
  Pure parser `lib/inventory/part-numbers-bulk.ts`, matching `part-numbers-bulk-server.ts`. Admins only.
- **810**: **charges and allowances** are invoice lines whose item is of the "Other Charge" kind (read from the entry's stored
  form input): positive = SAC `C`, negative = SAC `A`, amounts in cents, and they count toward the net beside the shipment lines.
  **Tax type** is a per-partner setting (`edi_partners.tax_type`, partner drawer; ZZ, VA, GS, ST, LS, CT) sent as TXI01: the
  invoice stores only the amount. **Credit notes** go as a credit memo (BIG07 `CR`; invoices now send explicit `DI`), through the
  same "Send by EDI" button and `/api/edi/invoices/[id]` (branches on the entry's type). Lines come from the credit's own stored
  lines, numbered 1..n (there is no order line to echo), their part number at the base unit; net from the lines, total from the
  A/R line, tax the difference. Refused with the reason: not posted, lines that do not add up, no goods lines, a unit with no EDI
  code, and a foreign-currency credit (its journal total is home currency).
- **856**: the carrier's **SCAC** (`sales_shipments.carrier_scac`, a field beside Carrier in both ship forms, PATCH accepts it) goes
  in TD5 (`B*2*SCAC*M*name`); **weights**: each package's gross weight (already captured in the packing drawer) goes in `MEA*PD*G`,
  and TD1 carries the gross total ONLY when every top-level pallet/carton has a weight and they are all one kind; a line issued
  from **several lots** is sent as one item per lot (LT batch, dates) ONLY when it sits in one place (one package or all loose)
  and the lots add up to the line, else as one item with no batch, as before (packing records contents per line, never per lot).
- Tests: `tests/invoice-link-backfill.test.ts`, `part-numbers-bulk.test.ts`, `edi-810-extras.test.ts`, `edi-856-extras.test.ts`;
  the existing e2e 810/856 scripts still pass on dev. **Not built / not verified**: no screen clicked through in a browser; credit
  memo, SAC and TD1 are a first cut against the common 4010 shape (each partner's guide decides the exact segments, and some want
  negative amounts on a credit memo). TA1, 999 and a multi-PO inbound invoice were built right after: see the next section above.

## EDI small gaps (2026-11-20)

- **One live 997 per received file is now a DATABASE guarantee.** Migration `0147` (a partial unique index on
  `edi_messages (org_id, app_doc_id)` for an outbound `997` of an `EdiFile`, status not void; it voids any duplicate first so
  the index can always build). `generateAck997` turns the index's 23505 into "return the winner" (`already: true`), so two
  simultaneous requests make exactly one file and both get it. Proven by a real concurrent call in `scripts/_e2e_edi_997.ts`.
- **Deleting an invoice made from shipments now un-invoices what it advanced** (`deleteDocument`, an `Invoice` block next to
  the Bill's): `shipment_lines.invoiced_qty`, the SO line's `billed_qty` and `sales_shipments.invoiced_amount` are reduced by
  exactly what its own line-level `shipment_invoice` links recorded (`greatest(0, …)`, links read BEFORE they are deleted). An
  invoice made before those links existed has none and is left as it was. Pinned in `tests/invoice-from-shipments.test.ts`;
  proven on dev by `scripts/_e2e_edi_810_out.ts`, whose Sales Order now deletes with no manual reset.
- **ISO code on the org's country list is editable** (Settings → Team → Countries, `components/country-iso-field.tsx`, admins;
  PATCH `/api/countries` already validated it). An entry whose name matched no code shows an amber empty box.
- **Terms, delivery address and the other side's part numbers now print on POs and sales orders**
  (`loadTradeDocumentForPrint` + `print-document-sheet.tsx`; `PrintDocument.doc` gained `paymentTerms`, `incoterm`, `shipTo`,
  `partNumberLabel`, and `PrintLine.partNumber`). Terms are the ones COPIED onto the order (`termsLabel`, `incotermLabel`); the
  delivery box is a PO's ship-to location (our company address only when it names none) or a sales order's customer address;
  each line prints "Supplier part no." (PO, per `item_part_numbers` / the supplier link, at the level ordered) or "Customer part
  no." (SO); a sales order's `party_ref` prints as "Your PO no.". `scripts/_e2e_trade_print.ts` (5 checks incl. the rendered HTML).
- **The 856 carries batch and dates** where a shipment line came from ONE lot (`lotsForLines`, pure): `LIN … LT <batch>` and
  `DTM 094/511/036`. The batch is the lot's `supplier_batch_no` (what is printed on the pack) else our `lot_no`. The lots come
  from the shipment's `issue_sale` movements (`ref_type = 'Shipment'`, `ref_id` = the shipment's entry id else its own id). A
  line issued from several lots, or an item on two shipment lines, gets NONE (packing records contents per line, not per lot,
  so a batch would be a guess). Proven through the real loader in `scripts/_e2e_edi_856_out.ts`.
- **Printable pallet/carton labels with a GS1-128 SSCC barcode.** An icon on each shipment row opens
  `/print/shipment-labels/[id]` (4 x 6 in, one label per package: from, ship to, PO, shipment, contents, barcode + `(00)` number).
  Data: `GET /api/inventory/shipping/[id]/labels` (`lib/inventory/sscc-labels-server.ts`; the delivery address only when every
  order on the shipment names the SAME one). The encoder is `lib/barcode/code128.ts`, written in-tree (no dependency was added:
  a download needs approval): subset C with FNC1 first, `00` + the SSCC = 20 digits. **`tests/code128.test.ts` guards the
  pattern table** (107 entries, each of six widths summing to 11, the stop 13, Code 128's own parity rule on the bar widths, all
  distinct, and an encode/decode round trip; a mistyped digit was proven to fail it). **Scanned once with a real scanner**
  (an iPhone barcode app reading the SSCC test barcode on a laptop screen, 2026-11-20: it read `00354123450000000014`
  correctly), which rules out a wrong pattern for the symbols that SSCC uses. A PRINTED label has not been scanned: print
  one at 100% and scan it before a customer relies on it. (The iPhone Camera app does not read Code 128; use a scanner app.)
- **Not done / not a gap**: a PO/SO "reopened" in the form: trade documents have no edit path at all (only ledger documents open
  with `editId`). The print/preview page (`/print/trade/[kind]/[id]`, linked from the list rows) is the read-only view, and it
  now shows the ship-to, terms and Incoterm; an EDITABLE reopen needs a PO edit path, which is a feature of its own.

## EDI Phase 3d: our 810 invoice for a customer invoice made from shipments (2026-11-20)

No migration. "Send by EDI" on a native Invoice's own page (`/accounting/transactions/[id]`, module `edi`) →
`GET/POST /api/edi/invoices/[id]` (`[id]` = the invoice's journal entry id) → `checkInvoice810` / `generateInvoice810` in
`lib/edi/outbound-server.ts`; pure rules `lib/edi/build/invoice.ts` (`buildInvoice`), writer `lib/edi/x12/810.ts`; drawer
kind `EDI_INVOICE`. `orderFactsFor` is now shared with the 856.

- **An invoice line is traced to its order line through line-level links.** `invoiceFromShipments` now records ONE
  `shipment_invoice` link per invoiced shipment line (`from_line_id` = the shipment line, `qty` base, `amount` net) beside
  the old per-shipment link. The 810 reads those: shipment line → SO line → THEIR line number (stored 850), THEIR part
  number and GTIN at the pack level ordered, the quantity in the order unit, the price per that unit. **An invoice made
  before this has no line links, so it is refused** ("send it by hand"), never guessed.
- Net, tax and total come from the invoice register row, so what is sent equals what was booked; TDS is in cents. The tax
  TYPE is not stored, so TXI goes out as `ZZ` with the amount only. One order → PO number in BIG04; several → on each line
  (`IT1` qualifier PO).
- **Refused, with the reason named**: not posted; no line links; the shipment lines no longer add up to the invoice net
  (it was edited after); an order with no customer PO number; lines that no longer match their 850; a unit with no EDI
  code; a line for another customer; the invoice not in the receivables register.
- **A REAL BUG FOUND AND FIXED ON THE WAY.** Since the sales-document refactor Phase 2 (a40bf772, 2026-10-21) an Invoice
  line with no item is refused, but `invoiceFromShipments` still sent item-less lines: **"Invoice from shipment" failed
  for every org** (found by running it on dev: "Every line needs a product or service"). The lines now name the item AND
  carry the new `DocLineInput.costedAtShipment`, which `planDocumentInventory` honours by NOT issuing the stock or
  booking COGS again (both were booked when the goods shipped). Pinned by `tests/invoice-from-shipments.test.ts`, proven to
  fail on the old code. No native-accounting org was live, so nothing in production was affected.
- Tests in `tests/edi-outbound.test.ts`; `scripts/_e2e_edi_810_out.ts` (6 checks on dev: runs the REAL
  invoiceFromShipments, which posts one ledger entry, sends the 810, then deletes the invoice and everything else).
- **Not built / not verified**: not clicked through in a browser. Credit notes (810 BIG07 CR), invoices not from shipments,
  charges/allowances (SAC), and early-payment terms are not sent. (The gap noted here, that deleting an invoice made from
  shipments left the shipment looking invoiced, was fixed the same day: see "EDI small gaps".)

## EDI Phase 3c: our 856 ship notice from a shipment, with its SSCC packing (2026-11-20)

No migration. An icon on each row of Shipping (module `edi`) → `GET/POST /api/edi/shipments/[id]` →
`checkShipmentAsn` / `generateShipmentAsn856` in `lib/edi/outbound-server.ts`; pure rules `lib/edi/build/shipment.ts`
(`buildShipNotice`), writer `lib/edi/x12/856.ts`. The drawer kind is `EDI_SHIP_ASN`.

- **Tree per order**: `S` shipment (DTM 011, TD5 carrier, REF*CN tracking, N1*SF us) → `O` order (`PRF` THEIR PO number and
  date, N1*ST their delivery address) → `T` pallet → `P` carton → `I` item (`LIN` THEIR line number with `BP` their part
  number, a GTIN, `VP` our item code; `SN1` the quantity in the unit the order was placed in). A package's SSCC is
  `MAN*GM`. Goods not packed hang under the order (an ASN with no packing is valid, so packing is optional).
- Quantity = shipment base qty ÷ the SO line's `units_per_order_unit`; THEIR part number and GTIN are only the code for
  the SAME pack level the line was ordered at (never the unit's code for a carton). Their line numbers come from the
  stored 850 (positional, same count guard as the 855).
- **BSN01** `00` for a first notice, `05` once an earlier 856 for the shipment was marked sent.
- **Refused, with the reason named**: shipment not Posted; a line with no Sales Order; an order with no customer PO number;
  lines that no longer match the 850; a unit with no EDI code (or different from what they ordered); **a package that
  holds goods of two orders** (one HL tree carries one order: pack each order separately); a line for another customer.
- Tests in `tests/edi-outbound.test.ts` (round trip through our own `parse856`); `scripts/_e2e_edi_856_out.ts` (7 checks
  on dev: inserts a minimal Posted shipment with pallet and carton directly, no stock or ledger, then deletes it).
- **Not built / not verified**: not clicked through in a browser. Batch and dates are added only for a line issued from one lot
  (see "EDI small gaps"). No weights or carton counts (`TD1`), no carrier SCAC code (free-text carrier only). Marking sent
  stamps nothing on the shipment.

## EDI Phase 3b: our 855 order acknowledgement from a confirmed Sales Order (2026-11-20)

No migration. "Acknowledge by EDI" on a Sales Order row (Sales Orders list, module `edi`) → `GET/POST
/api/edi/sales-orders/[id]` → `lib/edi/outbound-server.ts` (`checkSalesOrderAck`, `generateSalesOrderAck855`, plus the
shared `keepOutbound` / `envelopeFor` that 3c and 3d reuse). `EdiSendDrawer` is now generic (`kind`: `EDI_PO`,
`EDI_SO_ACK`). Pure rules `lib/edi/build/sales-order.ts` (`buildOrderAck`), writer `lib/edi/x12/855.ts`.

- **We are the seller**: BAK02 `AD` (accepted with detail, nothing changed) or `AC` (accepted with changes); BAK03 = THEIR
  PO number (`trade_documents.party_ref`), BAK04 their order date (the SO's `issue_date`, which the 850 path sets from it).
  Per line `PO1` echoes what THEY ordered with THEIR line number, then `ACK`s: `IA` as ordered, `IQ` quantity differs,
  `IP` price differs, `DR` promised date is not the one they asked for (date qualifier 067), `IR` a closed line.
- **What they ordered is read back from the stored 850** the order was created from (positional: the nth `PO1` is the
  nth SO line). Counts differ (someone added/removed a line, or a zero-amount line was dropped on creation) → refused,
  "acknowledge it by hand": their line numbers cannot be echoed honestly. An order keyed by hand has no 850 and
  uses its own numbers.
- **Refused, with the reason named, until**: the order has the customer's PO number, is **Confirmed** (so the 855 states
  what we promise), its units have an EDI code (and equal the unit they ordered in), and the partner has 855 on.
  Regenerating voids an unsent earlier 855 as superseded; marking sent stamps the SO's `sent_at`.
- Tests `tests/edi-outbound.test.ts` (the lines-no-longer-match guard proven to fail when removed);
  `scripts/_e2e_edi_855_out.ts` (8 checks on dev, cleaned up).
- **Not built / not verified**: not clicked through in a browser. A whole-order reject (BAK02 `RJ`) is not sent: reject
  by closing lines. No partial acknowledgement per delivery date (one `ACK` carries one date).

## EDI Phase 3a: a customer's 850 becomes a Sales Order (2026-11-20)

No migration. First slice of the sales cycle (`docs/prd-edi.md` Phase 3). A partner may now be a CUSTOMER (partner
drawer: "Partner is a" Supplier / Customer); a new customer partner defaults to sending 855, 856, 810 (+997 if ticked),
`EDI_DOCS_OUT` is now `850, 855, 856, 810, 997` (the outbound 855/856/810 are 3b–3d, not built yet).

- `parse850` (`lib/edi/x12/inbound.ts`): BEG03 = THEIR order number, BEG05 date, DTM 002 requested delivery, `N1*ST`
  (qualifier UL = GLN, else their own location code), PO1 with `BP` (THEIR part number), `VP` (OUR item code),
  `UP/EN/UK` (GTIN). **On an inbound order the qualifiers mean the opposite of our outbound 850** (there VP was theirs).
- `inboundOrderToSalesOrder` (pure, `lib/edi/inbound.ts`) + `apply850` / identifier resolution
  (`lib/edi/inbound-order-server.ts`, called from `processMessage`). **A DOCUMENT only**: `createTradeDoc` (no stock,
  no ledger); a person confirms it and it ships through Shipping as any SO does. SO: `party_ref` = their PO number
  (also the duplicate guard: the same number from the same customer is never created twice, case-insensitive),
  `expiry_date` = requested delivery, `issue_date` = their order date, delivery address from `findShipTo`
  (GLN, then code), lines through `salesOrderOptions` in OUR order unit for the pack level their identifier names.
- **Never guesses; one bad line refuses the WHOLE order** (a half order is a wrong order) and nothing is created:
  needs one identifier that resolves (BP via `resolvePartNumber` customer side, a GTIN we own — supplier-owned
  barcodes ignored, an item code); those that resolve must agree on item AND pack level; the quantity unit must be
  our order unit for that level (partner unit overrides first); a price is required; an unknown ship-to refuses.
  A price differing >1% from the item's list price is accepted but the file goes to review (the SO still exists).
  `BEG01` other than `00` (change/cancel) goes to review: that is Phase 4.
- The file is linked to the SO (`app_doc_type = 'SalesOrder'`); `TxnResult.soId` carries it.
- Tests in `tests/edi-inbound.test.ts`; `scripts/_e2e_edi_850_in.ts` (9 checks on dev, cleaned up).
- **Not built / not verified**: not clicked through in a browser. A VP matching one of our SKU codes is not read
  (the pack level would be a guess); only our item code, at the unit level. No tax is set on the lines (set it when
  confirming). Currency is taken as sent (CUR02) with no check against the customer's currency.

## EDI Phase 2d: we send our own 997 for the partner's files (2026-11-20)

No migration. `write997` (`lib/edi/x12/997.ts`, pure) writes one 997 per received functional group, all in one FA
group (`interchangeSets` in envelope.ts; `interchange` now delegates to it with byte-identical output). Everything is
**accepted (AK5/AK9 A)** on purpose: a 997 answers only whether our translator accepted the syntax, and a file we
stored was read in full (a file whose counts do not add up is refused and never stored). Whether we agree with the
CONTENT is a business answer (855/review), never a 997. **A 997 is never acknowledged** (FA groups skipped).

- Partner setting: "997" in `docs_out` (`EDI_DOCS_OUT`; partner drawer checkbox). When on, `receiveEdiFile` makes our
  997 for every received file (`ack` in its result); a failure is logged and never fails the upload. Otherwise a
  person uses "Make our 997 for this file" on the received file (`PATCH /api/edi/messages/[id] { action: "ack" }`).
- `generateAck997` (`lib/edi/inbound-server.ts`): one per received file (returns the existing one unless it was
  voided), linked by `app_doc_type = 'EdiFile'` / `app_doc_id` = the received message, takes a control number from
  the partner's counter, goes out in the SAME test/live mode as the file it answers. Delivered like an 850:
  download, deliver, mark sent. Sent/void audit rows now tag a PO only when the file is a PO's.
- Tests in `tests/edi-inbound.test.ts` (our 997 read back by our own reader and parse997; never-ack-a-997 proven to
  fail when removed); `scripts/_e2e_edi_997.ts` (6 checks on dev, cleaned up).
- **Not built / not verified**: not clicked through in a browser. (Two simultaneous "make" calls for one file: closed by 0147,
  see "EDI small gaps".) No TA1 (interchange acknowledgement), no 999
  (5010 implementation acknowledgement), no 997 with rejections (we never store a file we would reject).

## EDI Phase 2c: 810 invoices become a bill a PERSON creates (2026-11-20)

No migration. `parse810` (`lib/edi/x12/inbound.ts`): BIG (date, invoice no., PO no. in BIG04), CUR, ITD (due date
ITD06 or net days ITD07), IT1 (our PO line no., qty, unit, unit price, identifiers), TDS01 total in CENTS, TXI tax,
SAC charges (cents, A = allowance).

- **Nothing posts from the file.** Upload matches and PROPOSES (`TxnResult.proposal` + `match` in
  `edi_messages.result`); the EDI Files result shows invoiced vs received-not-billed per line and a "Create bill"
  button → `PATCH /api/edi/messages/[id] { action: "bill", index, taxRateId? }` (also needs Manufacturing) →
  `lib/accounting/edi-bill-server.ts`, which calls the ordinary `billFromReceipts`. It lives OUTSIDE `lib/edi`
  so the boundary guard (nothing in lib/edi posts, nothing outside imports the X12 adapter) still holds; the guard
  caught a first draft that imported the X12 reader directly (`invoiceSegmentsIn` now does it inside lib/edi).
- **Matching** (`invoiceToBill`, pure): a bill from receipts bills each receipt WHOLE, so the invoice is matched to
  the OLDEST RUN of the PO's receipts (same supplier, Posted, in the invoice's currency) whose unbilled quantities
  equal the invoiced quantities line for line AND carry nothing else unbilled; otherwise no proposal ("bill it by
  hand from Receiving"). Lines by PO line number, BP must agree, unit = order unit (×units per order unit) or base.
  A different price becomes that line's invoice price → purchase price variance / lot cost (P-03). Tax: the person
  picks the rate (the button asks when TXI is present). Charges/allowances are NOT on the bill and are named; a
  total that does not add up is named.
- **Twice is refused three ways**: an existing bill with that reference for the supplier (`ap_bills.reference`,
  case-insensitive) on upload and again before posting; the message is claimed (`status → processing`) for the
  post; `billFromReceipts` refuses receipts already billed. Before posting, the match is re-run and must propose the
  SAME receipts as when the file was read.
- Tests in `tests/edi-inbound.test.ts` (the "nothing else unbilled on the run" rule proven to fail when removed);
  `scripts/_e2e_edi_810.ts` (7 checks on dev: posts a real bill, then deletes it and confirms the receipt is
  un-billed and no ap_bills/journal row is left).
- **Not built / not verified**: nothing clicked through in a browser; invoices against several POs, partial billing
  of a receipt, charges onto the bill, credit memos (810 BIG07 CR) and sending our own 997 are not built.

## EDI Phase 2b: 856 ship notices become expected deliveries (2026-11-20)

No migration. Uploaded the same way as 997/855 (Supply Chain → EDI → Files → Upload). `parse856`
(`lib/edi/x12/inbound.ts`) reads the HL tree in whatever S/O/T/P/I order it is sent: an item belongs to the
nearest order (O, `PRF01` = our PO number) above it and is packed in the nearest pack/pallet (`MAN*GM` SSCC)
above it. Shipment: `DTM 011` shipped, `017`/`067` delivery, carrier `TD505` (else SCAC), tracking `REF*CN`
(else `BM`). Item: `LIN01` = our PO line number, batch `LIN LT` or `REF*LT`, `DTM 094` production, `511` best
before, `036` expiry.

- **One expected delivery per order, `source = "asn"`**, through the SAME `createExpectedDelivery` /
  `prepareDelivery` as a typed one, so Receiving's "Fill from this delivery" and the SSCC match work unchanged.
  Reference = `BSN02`, or `BSN02/PO` when one notice covers several orders (the unique index is per supplier).
- **Never guesses** (`asnOrderToDelivery`, pure): the line must be a line of THAT PO by number; our item code must
  agree when they send `BP`; the quantity must be in the line's order unit (×`units_per_order_unit` → base) or the
  base unit, as X12 codes resolved the way our 850 wrote them (partner overrides first). Anything else records
  NOTHING for that order and goes to review in words.
- **BSN01**: `00`/`06` records (a shipment already on record goes to review, never a second copy); `05` replaces
  one not yet received (old one cancelled to free the reference, new one created, old deleted; reopened if the new
  one fails); `01`/`03` cancels one not yet received. **A received delivery is never changed from a file.**
- Tests in `tests/edi-inbound.test.ts` (pack→base conversion proven to fail when dropped);
  `scripts/_e2e_edi_856.ts` (7 checks on dev, cleaned up).
- **Not built / not verified**: nothing clicked through in a browser; the dev run used a PO line with one base unit
  per order unit, so the pack conversion is unit-tested only. No 810, no outbound 997. Item-level SSCCs with no pack
  HL are not read (only `MAN` on T/P levels).

## EDI Phase 2a: reading what the supplier sends back — 997 and 855 (2026-11-20)

First slice of `docs/prd-edi.md` Phase 2. Migration `0146` (additive: `edi_messages.ack_status`, `acked_at`,
`ack_message_id`, `result`). 856 (ASN → expected delivery) and 810 (invoice → bill) are the next slices.

- **Inbound is an upload** (manual transport): Supply Chain → EDI → Files → "Upload a received file" →
  `POST /api/edi/inbound { fileName, content }` (≤ 2 MB). `lib/edi/inbound-server.ts`'s `receiveEdiFile`:
  1. `lib/edi/x12/read.ts` reads ONE interchange on the separators its own ISA declares (element = 4th char,
     component = ISA16, terminator = the char after it) and refuses, with the reason, any envelope whose SE / GE /
     IEA counts or control numbers do not add up. A partner's file is never read on our writer's assumptions.
  2. The partner is found from the ISA IDs (their `receiver_id` → our `sender_id`, case-insensitive). No match =
     refused, naming the IDs. Nothing is guessed.
  3. **Stored first**, as `direction = 'in'`; the existing unique `(partner, direction, interchange_no)` makes a
     re-upload a no-op that returns the first result (`duplicate: true`).
  4. Each transaction set is acted on; `result` keeps a sentence per set and `status` is processed / review /
     ignored / error. A file that threw part-way is `error` and may be processed again (PATCH `reprocess`).
- **997** → finds OUR outbound file by group control number and sets its `ack_status` (accepted / accepted with
  errors / partly accepted / rejected; codes kept in `error`). The Files list and the PO's Send by EDI drawer show it.
- **855** goes through **the same path as the supplier portal**: `recordSupplierResponse` was extracted from
  `submitSupplierResponse` (`lib/accounting/po-supplier-server.ts`), and both channels call it. BAK02 RJ/RD =
  decline; otherwise `lib/edi/inbound.ts`'s `ackToResponse` turns the ACK lines into confirm or proposed
  quantity/date per line (IA / IQ / IC / IB / DR / IS / IR), which is **stored for a person to decide, never
  applied**. A price change (IP) is never applied (same rule as the portal) and puts the file in review. A split
  line proposes the total and the latest date, and also asks for review. An unknown line, a quantity in another
  unit, a bad date or an unknown BAK02 refuses the whole acknowledgement into review, in words.
- **A test file (ISA15 = T) from a partner set to live is stored and ignored**, never applied.
- **Real bug fixed on the way (in main since the supplier portal, 6d244ef0)**: after the confirm branch,
  `submitSupplierResponse` had a bare `else` that set `rejected_at`, so **every proposed revision also rejected
  the PO** (stage Rejected outranks Revision proposed, and a rejected PO leaves Receiving; accepting the proposal
  never cleared it). Now only `kind === "decline"` rejects. Production had no supplier responses at all when this
  was found (checked read-only), so no real order was affected. Pinned in `tests/edi-inbound.test.ts`, proven to
  fail on the old code.
- **Not built / not verified**: we do not SEND a 997 for the partner's files yet; 856 and 810 are not read
  (they land in review as "not read yet"); nothing clicked through in a browser (server paths exercised on the dev
  DB by `scripts/_e2e_edi_inbound.ts`, 9 checks, cleaned up — the PO's creator is blanked during the run because
  the response path emails the creator).

## EDI Phase 1: outbound X12 850 for purchase orders, manual delivery (2026-11-20)

`docs/prd-edi.md` Phase 1. Migration `0145` (additive). Opt-in module key **`edi`** (`lib/modules.ts`; admin
turns it on per org). Screen Supply Chain → Purchasing → **EDI** (`/supply-chain/edi`, owned by `edi` via a rule
listed ABOVE `/supply-chain`), "Send by EDI" on each PO row. API `/api/edi/**` (owner `edi`, and on the MCP
`BLOCKED_PREFIXES`: AI connections cannot read or send trading-partner files).

- **Transport is manual** (decision D1, least-cost start): the file is generated and KEPT (`edi_messages.payload`,
  plus sha256); a person downloads it, delivers it through the partner's own portal/mailbox/SFTP, and marks it sent.
  Marking sent stamps `trade_documents.sent_at` the same way the email path does (first send only). A file not yet
  sent may be voided; regenerating voids the waiting one as superseded. A SENT file can never be voided.
- **Layers**, all in `lib/edi/**`: `model.ts` (canonical `EdiOrder`, no segments), `build/purchase-order.ts` (pure,
  PO facts → `EdiOrder`) + `purchase-order-server.ts` (loads facts), `validate.ts` (pre-send: names the line, never
  guesses), `x12/envelope.ts` + `x12/850.ts` (wire), `partner.ts` (profile rules), `edi-server.ts` (db half).
  `tests/edi-x12.test.ts` guards that nothing in `lib/edi` posts stock or ledger and that nothing outside `lib/edi`
  imports the X12 adapter (both proven to fail on a real violation).
- **Partner profile** (`edi_partners`, one per party, admin-only writes): test/live (ISA15 T/P), 004010 or 005010,
  both ISA IDs + qualifiers, optional GS app IDs, docs out (850 only for now), "must carry their part number"
  (default on) / "must carry a GTIN", unit-code overrides (our unit → their 2-character X12 code, checked first).
- **Control numbers**: `edi_partners.next_control_no`, ONE `UPDATE … RETURNING`, never reused (a voided file keeps
  its number); unique `(partner_id, direction, interchange_no)` stands behind it. ISA13 = GS06 = that number, ST02
  0001. Taken only AFTER validation passes. (The PRD sketched an `edi_control_numbers` table; one counter column on
  the partner does the same job for one direction.)
- **What the 850 carries**: BEG (PO no., date), CUR, REF*11 (our account number with them), FOB (Incoterm,
  qualifier 01, place as ZZ), ITD (net days, discount), DTM*002, N1 BY/SE/ST with GLN as `UL` + N3/N4 (a state
  longer than 2 characters is left out, not truncated), PO1 in the ORDER unit with VP (their part number for that
  pack level) / UP-EN-UK (GTIN for that level by its real length) / BP (our item code), PID, PO4 pack content in the
  base unit, per-line DTM when it differs, CTT, AMT*TT. Element values are cleaned (no separators, accents dropped,
  ASCII only). Dates are sliced from YYYY-MM-DD, never parsed. **It is a first cut**: each partner's implementation
  guide decides the exact segments; anything partner-specific belongs in the profile, never hard-coded.
- **Not built / not verified**: nothing clicked through in a browser (server paths exercised on the dev DB by
  `scripts/_e2e_edi_850.ts`, which produced a real 850 from a dev PO and cleaned up). No transport other than
  manual; no 997 or any inbound file (Phase 2); no checking against a real partner's guide or test system yet; the
  partner screen offers suppliers only (customers come with Phase 3).

## EDI foundation: expected deliveries (2026-11-20)

Phase 0 item 6, the last groundwork piece. Migration `0144` (additive, three tables). Rules
`lib/inventory/expected-delivery.ts` (pure), server `expected-delivery-server.ts`, tests `tests/expected-delivery.test.ts`.

- **An expected delivery is what a supplier SAYS is coming** (an ASN, X12 856 / DESADV, or typed from a dispatch
  note): header (supplier, PO, their reference, ship/expected date, carrier, tracking), lines (PO line + item, base
  qty, their batch, production/best-before/expiry, optional SSCC) and announced packages (SSCC, one nesting level).
  **A claim, never stock**: nothing posts until the goods are counted and the receipt posts through
  `postGoodsReceipt`. `source` = manual | asn (nothing writes asn yet).
- **"Received" is not stored.** A delivery is received while `goods_receipt_id` points at a receipt; voiding the
  receipt deletes its row, the FK sets the link null, and the delivery is expected again by construction. Only
  `status = cancelled` is stored (`deliveryState`). A received delivery cannot be cancelled or deleted.
- One reference per supplier: partial unique `(org, supplier, upper(reference)) WHERE reference IS NOT NULL AND
  status <> 'cancelled'` (SQL only, an expression index). A delivery naming a PO takes its supplier from the PO and
  every line must be one of that PO's lines, for that line's own item. A line's SSCC missing from the package list is
  added as a package. Item delete is blocked by an expected-delivery line (`itemReferences`).
- **Receiving**: Receiving → "Expected deliveries" lists and records them (against an open PO). In the receive
  drawer, a PO with announced deliveries shows "Fill from this delivery", which stages the lines
  (`prefillFromDelivery`: one draft per PO line, a receipt line per batch, no lot number so the server assigns one,
  lines the PO no longer expects left out, ones over what is still expected named) and sets the delivery note. The
  receiver still counts and corrects. `POST /api/inventory/receiving` takes `expectedDeliveryId`, checks it BEFORE
  posting (still expected, same PO) and links it only after; a receipt staged for approval is not linked.
- **Receipt SSCCs are matched**: `GET /api/inventory/receiving/[id]/sscc` now returns `{ recorded, expected }`
  (`matchSsccs`: matched / not scanned yet / not on the delivery), shown in the pallet-label drawer.
- **Not built / not verified**: nothing clicked through in a browser (server paths exercised on the dev DB by
  `scripts/_e2e_expected_deliveries.ts`, cleaned up). A receipt that goes through approval, or is corrected with
  Edit (void and repost), is not re-linked to its delivery. Deliveries without a PO can be created by the API but not
  the screen, and cannot pre-fill "Receive without a PO". No inbound ASN parser yet (Phase 1+).

## EDI foundation: SSCC — packing shipments, capturing pallet labels on receipts (2026-11-20)

Phase 0 item 5. Migration `0143` (additive). Rules `lib/inventory/sscc.ts` (pure), server `sscc-server.ts`, tests
`tests/sscc.test.ts`. An SSCC (AI 00) = extension digit + GS1 Company Prefix + serial reference + check digit.

- **The org's GS1 Company Prefix** (`organisations.gs1_company_prefix`, 4-12 digits, Settings → Company, with the
  extension digit) is what its GS1 office assigned: validated for shape, never invented. No prefix = packing refused
  with where to set it.
- **Allocation is one `UPDATE … RETURNING` on `sscc_next_serial`** (8 concurrent allocations on dev: all unique),
  backed by a unique `(org_id, sscc)` index. The counter only goes up: a removed package's SSCC, or one taken by a
  save that then failed, is never re-used (a gap costs nothing; a re-used SSCC mislabels a pallet). Everything is
  validated BEFORE a serial is taken. Changing the prefix does not reset the counter.
- **Packing** (`shipment_packages` + `shipment_package_lines`, Shipping list → package icon): a pallet, or a carton
  (any pack type) optionally on a pallet, ONE level deep; contents in item base units per shipment line, never more
  than the line shipped minus what is already packed. A pallet with packages on it can't be removed. Packing moves
  no stock and posts nothing; only a Posted shipment can be packed.
- **Receipts** (`goods_receipt_packages`, Receiving list → boxes icon): record the supplier's pallet/carton SSCCs,
  typed or scanned (18 digits, "(00)…" or raw "00…"); the check digit is verified, so a misread label is refused.
- **Not built / not verified**: no printed GS1-128 label yet (`buildGs1({ sscc })` produces the data; rendering the
  barcode is its own piece); the receipt SSCCs are not matched against an expected delivery (that is the next Phase 0
  item); nothing clicked through in a browser (server paths exercised on the dev DB, then restored).

## EDI foundation: trading terms and supplier contacts (2026-11-20)

Phase 0 item 4. Migration `0142` (additive, nothing back-filled). Rules `lib/party-terms.ts` (pure), tests
`tests/party-terms.test.ts`.

- **On `parties`** (written directly, like `lead_time_days`; validated in `partyEdiValues`, which now takes the party
  id on an edit so pairs are judged against what is stored): `our_account_number` (the number THEY know us by),
  early-payment discount `discount_percent` + `discount_days` (both or neither, and the days must be before the net
  payment terms), and a default `incoterm` + `incoterm_place` (the eleven ICC Incoterms 2020 rules; a term needs its
  named place and a place needs a term).
- **Copied onto every trade document when created** (`trade_documents.payment_terms_days`, `discount_*`,
  `incoterm*`, via `termsForDocument` in `createTradeDoc`), so changing a party's terms never rewrites an order
  already sent (checked against the dev DB). Only the Incoterm can differ per order (PO/SO form, pre-filled from the
  party); payment and discount terms are the party's, not renegotiated per order.
- **Supplier contacts: `party_contacts`**, deliberately NOT the collections `contacts` table (auto-chase settings,
  keyed to the customers view). Name, role (orders / accounts / logistics / quality / EDI / other), email or phone
  (at least one), one primary per supplier by partial unique index. Routes `/api/parties/suppliers/[id]/contacts[/id]`,
  admin-only writes (same as editing a supplier). Shown in the supplier drawer, edit mode only.
- **Not built / not verified**: nothing clicked through in a browser; terms are not printed on the PO/SO PDF; a
  reopened PO/SO does not show its stored Incoterm; the discount is not applied to any payment or ageing (it is
  recorded for documents and EDI, nothing more); customers get the terms fields but not `party_contacts`.

## EDI foundation: customer delivery addresses (2026-11-20)

Phase 0 item 1's last piece. Migration `0141` (additive, nothing back-filled). `party_ship_to`: a customer's delivery
points (stores, DCs), each with the 0139 structured address + ISO country + GLN, a contact, and `code` = the
CUSTOMER's own name for the place (their EDI order may send it instead of a GLN). Rules `lib/customer-ship-to.ts`
(pure, reuses `addressValues`), writes `customer-ship-to-server.ts`, tests `tests/customer-ship-to.test.ts`.

- **One default, one row per code (case-insensitive), one per GLN, per customer** — partial unique indexes in the
  migration are the real guard (the code one is on `upper(code)`, not declarable in drizzle). The server pre-checks the
  same for a friendly message. The first active address a customer gets becomes its default; deactivating the
  default clears it and promotes nothing.
- **A Sales Order names its delivery address** (`trade_documents.customer_ship_to_id`). `resolveSalesOrderShipTo`:
  `undefined` = the customer's active default, `null`/"" = none on purpose, an id must be an ACTIVE address of THAT
  customer. The form sends the field only when the customer has addresses, so older callers get the default.
- **An address a sales order uses can't be deleted** (the FK's set-null would silently make the order say nothing
  about where it goes); it is set Inactive instead.
- UI: "Delivery addresses" inside the customer drawer (edit only; each address saves on its own, apart from the
  drawer's Save), and a "Deliver to" picker on the Sales Order form. Routes `/api/parties/customers/[id]/ship-to[/id]`,
  any org user (same rule as editing a customer). `findShipTo` (GLN, then code; exact only) is the inbound lookup.
- **Not built / not verified**: nothing clicked through in a browser (server rules exercised against the dev
  database, including a real SO taking the default). A saved SO does not show its address when reopened (same gap
  as a PO's ship-to); the SO PDF does not print it; shipments do not carry an address yet (comes with the 856/SSCC);
  the order points at the live address, it does not keep a copy of it as it was when ordered.

## EDI foundation: part-number cross-references (2026-11-20)

Phase 0 item 2 of `docs/prd-edi.md`. Migration `0140` (additive). A part number is a PARTNER's code for one of our
items at one pack level: `side = supplier` is their number on a supplier link (X12 VP on our PO); `side = customer`
is a customer's code for what we sell them (X12 BP on their order). Rules `lib/inventory/part-numbers.ts` (pure),
writes `part-numbers-server.ts`, tests `tests/part-numbers.test.ts`.

- **Its own table (`item_part_numbers`), deliberately NOT `item_identifiers`.** A barcode is unique across the org (a
  scan has no partner); a part number only means something with its partner, so it is unique per
  `(org, party, side, code_key)`. Folding them together would either refuse two suppliers both using "A100" or let a
  scan match a partner code.
- `code_key` = trimmed, spaces collapsed, upper-cased. Hyphens and dots are KEPT (`AB-100` is not `AB100`): never guess.
- **One per pack level**: a supplier link has unit/inner/outer; a customer code is for the item's base unit, or for a
  sales SKU at one of its levels. A document line takes the part number of the level it is ordered at
  (`partNumberForLevel`, which maps order-options' `base`/`supplier`/`addl`), and NEVER falls back to the unit's
  number: the bag's code against a carton quantity orders the wrong pack (test proven to fail on that fallback).
- **`item_supplier_skus.supplier_sku` / `item_code_by_supplier` are legacy and no longer written.** Checked before:
  `item_code_by_supplier` was empty everywhere; `supplier_sku` held 2 values on production (1 on dev), copied by 0140
  as unit-level part numbers. Drop both columns in a later migration. The PO items view (`po-workflow-server.ts`)
  now shows the part number for the line's level.
- UI: the supplier drawer's "Supplier's part numbers" fold; a "Customer part numbers" panel on any sellable item
  (`components/customer-part-numbers.tsx`, `/api/inventory/customer-part-numbers`, admin-only writes, ungated like SKUs).
- `resolvePartNumber(org, party, side, code)` is the lookup an inbound EDI order will use: exact key or null.
- **Not built / not verified**: no screen clicked through in a browser; the supplier-link save path was typechecked
  and unit-tested, the customer path exercised against the dev database. Part numbers are not yet printed on the PO PDF
  or the new-document form, and nothing reads customer part numbers yet (no inbound EDI).

## Co-Manufacturer workspace and customer materials (2026-12-21)

**Renamed "Dyeing" on 2026-12-30 (product owner): the menu tab and the Modules card both say Dyeing, and new text must too. Older notes below keep "Co-Manufacturer".** Before that, the Processing workspace was called **Co-Manufacturer** (the product owner's word: it covers toll processing and contract manufacturing both). Only the label changed: the module key stays `customer_stock`, no URL moved, and the admin Modules card reads "Co-manufacturing".
A customer's goods are items too, but never yours to trade, so `ap_items.customer_material` (migration `0169`, additive, false for every existing item) marks them. **`GET /api/inventory/items` and `/api/accounting/items` leave them out unless a screen asks (`?customerMaterial=only`)**, and that one choke point keeps them out of Products & Services and every picker (documents, BOMs, formulas, receiving, shipping, adjustments); the stock reports, reorder suggestions and the inventory dashboard filter them too. A new reader of `apItems` that lists items for a person must make the same choice. They are created and listed under Co-Manufacturer > Customer Materials (`components/customer-stock/materials.tsx`); a created one is a stocked raw material with sell and buy switched off. It is chosen when the item is created: items never move between the two lists (the server refuses both directions). `tests/customer-material-items.test.ts` guards the filters. Dev branch has 0169; production gets it on the next deploy.

## Dyehouse dashboard and batch schedule (2026-12-22, migration `0170`)

Product owner: the Co-Manufacturer module is now for DYEING; co-packers and knitters get their own module later.
- **Batch schedule** (`/supply-chain/schedule`): machines by day, hours planned against `work_centres.hours_per_day x parallel_units`
  less stoppages; drag a Planned batch to another day or machine; "Push plan forward" previews then moves what no longer fits.
  Rules pure in `lib/dyeing/schedule.ts`. Every day is a working day; there is no time-of-day sequence within a day.
- **Dyehouse dashboard** (`/supply-chain/dyehouse`): exceptions only, read-only, no money, built from the same server functions as the screens it links to.
- **Not built** (from the same request): job card with shade and due date at receipt, roll-level weights, floor station views,
  printed QR traveller, shade-check gate, process stages, shade-order sequencing and wash-outs, split-grade output.

## Job card on a customer's lot (2026-12-22, migration `0171`)

What the customer asked for: **shade, wash, promised date**, note. One card per lot (`lot_job_cards`, key `lot_id`), entered on the
goods-in line or later (Customer-owned stock row), printed at `/print/job-card/[lotId]`. Re-lot copies it to every new lot; merge keeps
shade/wash only when all sources agree and takes the EARLIEST promise (`lib/dyeing/job-card.ts`). Two shades from one customer lot = re-lot
first (goods-in refuses the same customer lot twice). Shown on Machine Batches and the Batch Schedule (red when planned past the promise),
and on the Dyehouse dashboard as late / planned after the promise / due within 3 days (open lots only: quantity still with us).
Words and a date only: nothing moves or posts. Check: `scripts/_e2e_job_cards.ts` (dev). Not built: on-time delivery KPI, shade as a picked list
or link to a formula, promised date on the delivery note.

## Roll lists on a customer's lot (2026-12-22, migration `0172`)

A lot may be weighed **roll by roll** (`lot_rolls`; typed at goods-in or later on Customer-owned stock: `24.6`, `R12=24.6`). Free rolls of a
lot add up to what is free in it (within 0.01). **A listed lot is batched only in whole rolls** (suggest groups them, `lib/dyeing/rolls.ts`;
`createLoads` refuses a quantity-only batch and claims rolls with one conditional update). A roll is free when in no batch or a Cancelled one.
Convert and merge refuse a lot with free rolls (remove the list first). Nothing moves or posts. Check: `scripts/_e2e_rolls.ts` (dev).
Not built: finished-roll weights after dyeing, roll barcodes, rolls on the delivery note, choosing rolls one by one in the drawer.

## Floor station (2026-12-22, no migration)

`/supply-chain/station` (Co-Manufacturer > Production): one touch screen with three stations — **Dye kitchen** (weigh), **Machine** (start,
finish, log a stoppage), **Inspection** (Pass / Hold / Fail on finished batches with no passing check) — filtered by machine, remembered per
device, and a scan box that matches batch or lot numbers. It has NO rules or routes of its own: every action is the same API the Machine
Batches screen uses, so permissions are unchanged. The gate station is Receive goods. Not built: a restricted floor-only login, timed
dosing steps, printed batch QR, shade gate before draining.
**Floor login** (role `floor`, Settings → Team; lands on `/floor`): `requireOrg()` refuses it everywhere except handlers passing
`allowFloor` — the station's actions only, listed in `tests/floor-boundary.test.ts`. It can start but not cancel a batch and is
sent no cost figures. Never set `allowFloor` on anything the station does not need. (Supersedes "restricted floor-only login" above.)

## Customer materials are built from picks (2026-12-22, migration `0173`)

A customer material (`ap_items.customer_material`) is never a typed name: type, structure, rib ratio and Lycra are required; size, fibres, yarn lines and Lycra denier are optional.
Name, `FAB-`/`TRM-` code and kg are set by the server. Rules `lib/dyeing/material-spec.ts` (pure), writes `material-spec-server.ts`, one creation path `POST /api/inventory/materials`.
Exact repeats are refused (unique index on `material_spec_key`); once referenced, filled fields lock and blanks fill once. Colour, finish, width, GSM and certified claims belong to the lot or job card, never the item.
**Woven is not designed yet** (no woven document seen; ends/picks and metres are needed). Older typed materials read "Details missing".

## Co-Manufacturer receiving and rework (2026-12-23, migrations `0174`, `0175`)

The agreed design is `docs/prd-receiving.md`. Receiving follows the exporter's gate pass (both gate pass and received weights are kept); rework returns go back onto the ORIGINAL lot and rework batches are re-runs, kept apart from first-pass loss. Custody only: nothing posts.
Never bundle a Pantone colour list or values: users type TCX/TPG/TSX codes from their own book. Say "Expected Completion Date", not "promised date".
Not built yet: delivery challan changes, testing report, per-exporter test requirements, GSM history, billing of exporter-fault rework. `_e2e_machine_loads` and `_e2e_process_tracking` still expect the word "load" in messages.

## Terminology: the screens say "batch", older notes and comments say "load" (2026-12-21)

Product owner: "I am not comfortable with the term LOAD", then chose **Batch**. Every word a person reads (screens, menus, messages,
the delivery note, the weigh-out sheet, the bible) now says **batch** / **machine batch**: "Machine Batches", "Batch Reports", "Plan machine
batches", "Finish a batch". **"Load factor" is shown as "Fill"** (how full the batches were against the machine's largest). Deliberately NOT changed,
so nothing breaks: web addresses (`/supply-chain/loads`, `/supply-chain/load-reports`), code and file names (`loads-drawer.tsx`, `loadReports`),
database names (`process_batches` already said batch), the `PB-` numbers, comments, and the sections of this file below, which keep the older word.
A "batch" is one run of goods on one machine: it is NOT a supplier's batch number on a received lot, a BOM's batch size, or a lot (stock on hand);
keep those apart on any screen that shows more than one. The rename was done with the TypeScript parser over string literals and JSX text only
(a blunt find-and-replace turned "Could not load the report" into "Could not batch the report" in the dry run), skipping verbs; **when adding text,
write "batch"**. Pallet/Unit Load in `lib/inventory/uom.ts` is the official X12 code name and stays.

## Customer-owned stock and re-lotting (2026-12-21, dev branch; Phase 1 of `docs/prd-toll-dyeing.md`)

Built for a prospective toll dyehouse but **industry-neutral on purpose** (product owner: "it fits other users as
well": co-packers, contract manufacturers, any manufacturer that turns a supplier's lot into internal lots).
Migration `0159` (additive; applied to the dev branch only). Opt-in module `customer_stock` (also needs Manufacturing).

- **Ownership is a property of the LOT** (`inventory_lots.owner_party_id`, null = ours), not a second item. A
  customer-owned lot costs 0, posts **no journal entry**, and is held in the same lot/placement/movement tables, so
  location, traceability and audit work unchanged. `lib/dyeing/ownership.ts` is the one rule (`lotsForIssue`).
- **Every path that treats stock as ours must exclude owned lots.** Done: `planIssue` (needs `forOwnerId` to see
  them), `recalcItemCache` and `onHandBySku` (cached qty and value are OURS only, so they tie to the GL),
  `mo-allocations` `lotsFor`, `adjustments` (count and write-down refuse an owned lot, pickers exclude them), the
  Item Ledger, the by-lot valuation and Stock Status "Where". **A new reader of `inventory_lots` must make the same
  decision** — `tests/customer-stock-architecture.test.ts` guards the ones above, not future ones. Not yet reviewed:
  lot traceability/genealogy screens, EDI 856 lot lookup, `/api/inventory/lots`.
- **Receiving goods** (`lib/dyeing/owned-stock-server.ts` `postClientReceipt`, `/api/customer-stock`, `CRN-` series):
  one `client_receipts` row, one owned lot per line through `commitReceipt` (internal lot number system-generated,
  the customer's own number in `source_lot_no`). Voidable only while every lot is untouched.
- **Re-lot** (`relotLot`, `/api/inventory/relot`, `RLT-` series, `lot_relots` keeps from→to): moves quantity from one
  lot into new lots at the SAME unit cost, so value and the books do not change. New lots keep the original's
  received date (FIFO age), expiry, supplier and owner; they are placed where the stock was. Movement types
  `relot_out`/`relot_in` are excluded from the Item Ledger (like transfers). Allocated stock cannot be moved.
  **There is no "undo re-lot" yet.** Reachable from Customer-owned stock and from Stock Valuation → Detail (by lot).
- neon-http: validate everything first; a failure creating new lots deletes what it created; a failure AFTER the
  source lot is reduced is logged, not rolled back (known window, see the code).
- Proven by `tests/client-owned-stock.test.ts` (rules), `tests/customer-stock-architecture.test.ts` (source guards,
  each with a negative control) and `scripts/_e2e_customer_stock.ts` (25 checks against the dev database, cleans up).
  **Not clicked through in a browser.** Not yet built from the PRD: roll-by-roll records, labels, customer stock
  statement, machine capacity and batch splitting (Phase 2), recipes (3), loss tracking (4), delivery and invoice (5).

## Machine capacity and load splitting (2026-12-21, dev branch; Phase 2 of `docs/prd-toll-dyeing.md`)

Industry-neutral (dyehouse winches, blenders, presses). Migration `0160` (additive; applied to the dev branch only).
Rules pure in `lib/dyeing/split.ts` (`suggestSplit`, `checkLoads`, `fillLoadsFromLots`, `loadFactor`), db half
`lib/dyeing/batches-server.ts`, routes `/api/production/batches[/suggest|/[id]]`, screens Work Centres (capacity
fields) and `/supply-chain/loads`; planned from Customer-owned stock (tick lots → Plan machine loads).

- **Capacity is optional and on the work centre**: `max_load`, `min_load`, `load_uom`, `cycle_hours`,
  `parallel_units`, `kind`. Null max = no limit, so every existing centre behaves as before. `capacityFrom`
  (`lib/inventory/work-centres.ts`) returns only the fields a body names, so an edit form that omits them cannot clear them.
- **A load PLANS, it does not move stock and never posts.** `process_batches` (one machine, a planned quantity, a
  `PB-` run-lot number) and `process_batch_lots` (which lots, how much). A load may take pieces of several lots of
  ONE owner (own stock and a customer's, or two customers', are refused) and a lot may feed several loads.
- **A load HOLDS its quantity**: a lot's free quantity = remaining − allocated to MOs − planned in loads that are
  Planned, Running **or Done**. Done keeps holding on purpose: planning never reduces the lot, so releasing on
  completion would let the same quantity be planned and processed twice (found by the dev e2e, not by reading).
  Only Cancelled frees. `relotLot` counts planned quantity as held, so a lot cannot be converted out from under its loads.
- Concurrency: neon-http has no transactions, so `createLoads` inserts, then re-checks every lot's headroom and
  deletes its own batches if over-booked. Two simultaneous plans of one lot can BOTH be rejected (safe, strict);
  they can never both stand.
- **Split rule**: fewest loads that respect the largest load, then as even as possible (a 1,100 lot on a 500
  machine is 3 × 366.67, not 500 + 500 + 100); a load under the smallest is returned with a warning, never dropped.
- A work centre with loads cannot be deleted (make it inactive). Status: Planned → Running → Done, or Cancelled; Done is final.
- Proven by `tests/dyeing-split.test.ts` (rules, `capacityFrom`, source guards) and `scripts/_e2e_machine_loads.ts`
  (against the dev database, cleans up). **Not clicked through in a browser.**
- **Not built from the PRD**: MO link in the UI (the column exists, `moId` is accepted by the API), the date-axis
  load board with clash detection, kg throughput and load factor in the machine utilisation report, multi-stage
  routing per order, and planning from Stock Valuation by lot (own stock).

## Merging lots and planner modes (2026-12-21, dev branch; no migration)

The owner's correction to "lot splitting": depending on the scenario lots are **merged** as well as split. Two
things, both industry-neutral (a co-packer blending supplier lots, a processor combining small customer lots).

- **Planner modes** (`planByMode` / `suggestFill` / `assignSources`, `lib/dyeing/split.ts`; picked in the loads
  drawer when 2+ lots are selected): **even** (lots are COMBINED, then split into the fewest even loads: 120 + 200 +
  180 fit one 500 load), **fill** (full loads first, then a remainder; a sliver under the smallest load is shared with
  the last full load) and **apart** (each lot on its own loads, never sharing one: keeps a shade or batch distinct).
  Apart works by an optional per-load `lotId` on `POST /api/production/batches`: that load draws only from that lot;
  the rest draw oldest first. `suggest` takes an optional `mode` and returns `loadLots` beside `loads`.
- **Many lots into ONE lot** (`mergeLots`, `lib/dyeing/merge-server.ts`, rules pure in `lib/dyeing/merge.ts`,
  `POST /api/inventory/merge-lots`): the mirror of re-lot, over the same `lot_relots` table (several rows share one
  `relot_id`, one per source), `relot_out` movements and the `RLT-` series. Reachable from Customer-owned stock
  (tick lots, "Merge into one lot") and from Stock Valuation → Detail (by lot) for our own stock.
  **Decided rules**: cost is the **weighted average of the quantity TAKEN**; expiry, best-before and production date
  are the **earliest** of the sources; the received date is the **earliest** source, so a merged lot never looks
  fresher for FIFO; **one item and one owner only** (own and customer stock never mix, nor two customers); a
  supplier, batch, descriptor or customer lot number is kept only when every source agrees, else left blank (the
  lineage still names every part). Value is conserved and **nothing posts**. Partial takes are allowed.
- Each source is **claimed first in one atomic statement** that cannot go below what is allocated or planned (the
  hold in `allocatedByLot` covers MO allocations and machine loads alike), so two merges, or a merge and a re-lot,
  of the same lot cannot both succeed; a failure gives every claim back and removes the new lot.
- **Known**: a typed lot number is honoured only for Raw Material and Stock Item (Finished Product and WIP always
  get a generated one, as for any receipt). A typed lot number ending in a very long run of digits overflows the
  shared number series (32-bit parse in `reconcileUserNumber`) and fails with a 500: it affects every receipt path,
  found here, not fixed. The merged lot's unit cost is rounded to 6dp, so on very large quantities the lot's value
  can differ from the sources' by a fraction of a cent. **There is still no "undo a merge" or "undo a re-lot".**
- Proven by `tests/dyeing-merge.test.ts` (26: rules, modes, source guards with a negative control) and
  `scripts/_e2e_lot_merge.ts` (31 checks on the dev database: cost, expiry, age, value conserved, no journal entry,
  lineage, owners, held quantity, a simultaneous race, cleanup), plus planner-mode checks in
  `scripts/_e2e_machine_loads.ts`. **Not clicked through in a browser.**

## Customer deliveries (2026-12-21; Phase 5 slice 1 of `docs/prd-toll-dyeing.md`)

Owner's brief: we are the **subcontractor**; the customer's goods are tracked by **quantity and lot number only** until the cycle completes,
and **existing functionality must not be disturbed**. So a delivery is its **own record**, never a `sales_shipment`: Shipping, `postShipment`,
`invoiceFromShipments` and `deleteDocument` are untouched. Migration `0163` (additive: `customer_deliveries`, `customer_delivery_lines`;
**dev branch only**). Rules pure in `lib/dyeing/delivery.ts`, db half `delivery-server.ts`, routes `/api/customer-stock/deliveries*`
(module `customer_stock`), page `/supply-chain/customer-deliveries`, print `/print/customer-delivery/[id]`.

- **Nothing posts**: no journal entry, no cost, no stock value, and our own cached on-hand is unchanged (proved by the e2e). **`lib/dyeing` may
  not import the ledger** (`tests/customer-stock-architecture.test.ts` enforces it, and caught the first draft): the invoice number is resolved by
  the routes through `lib/accounting/delivery-invoice.ts`.
- **What is deliverable** is per (finished load, source lot) share: that load's out apportioned to the lot, less what live re-runs took, less what
  earlier deliveries took; only while the load is Done and its quality is not Hold/Failed (`isDeliverable`, Phase 4). The server recomputes it on
  post, never trusting the browser.
- **A delivery frees quantity on the customer's LOT: what went out plus the lot's share of the loss** (`releaseFor`: `q x loaded / final`, the last
  delivery of a lot sweeps the remainder so the lot empties **exactly**, re-runs included). The lot is claimed in one atomic statement, placements
  are taken from where it was (a gap in the recorded placements is drift, not a reason to refuse goods leaving), and a movement of zero cost,
  type `deliver_owned`, is written. A failure part-way puts back exactly what this call took.
- **The one shared change**: `allocatedByLot` (valuation.ts) subtracts the quantity deliveries have freed from the hold machine loads place on a lot
  (a Done load keeps holding, so without this a part-delivered lot stayed blocked). Looked up only when a load holds something, so a tenant with no
  deliveries is unaffected; every existing loads/formulas/merge e2e still passes.
- **"Invoiced" is DERIVED from links** (`delivery_invoice`, `fromType CustomerDelivery`), never a counter: deleting the invoice removes its links
  (`deleteDocument` already does) and the delivery is free again with no change to that function. A delivery on an invoice cannot be voided.
- Proven by `tests/customer-delivery.test.ts` (14) and `scripts/_e2e_customer_delivery.ts` (35 checks on the dev database: held and over-quantity
  refused, quantity and hold freed, exact emptying with a re-run, no journal entry, own stock unchanged, void restores, invoiced guard, cross-org).
  **Not clicked through in a browser; migration 0163 not on production yet.**
- **Slice 2 (2026-12-21, migration `0164`, dev branch only): service rates and the invoice from deliveries.** `service_rates` (a rule: service
  item, rate, basis `qty_out`/`qty_in`, optional minimum charge, optional customer and goods; most specific wins; one ACTIVE rule per scope by a
  SQL-only `coalesce()` unique index). Pure rules `lib/dyeing/rates.ts`, db `rates-server.ts` (never touches the ledger), invoice in
  `lib/accounting/delivery-invoice.ts`, routes `/api/customer-stock/rates*` (admin writes) and `/deliveries/invoice` (admin; `preview: true` returns the
  plan and writes nothing: the SAME plan posts, so preview and post cannot differ).
  - **The billed item must be a non-stock service with an income account** (`checkServiceItem`, and re-checked at invoice time), so billing can never
    issue stock or book cost. The invoice goes through the ordinary `postDocument` Invoice path (customer tax and terms), exactly like
    `invoiceFromShipments`, which is untouched, as is `deleteDocument`.
  - **A delivery line is on at most ONE live invoice, enforced by the database**: partial unique index `transaction_links_delivery_line_unique` on
    `from_line_id` where `relation = 'delivery_invoice'`. If linking fails (two invoices at once) the just-posted invoice is deleted again and the error
    names it; if even that fails the message says to delete it by hand. Proven with two simultaneous invoices: exactly one stands, none left behind.
  - **Goods re-run BEFORE delivery are billed, once (2026-12-25, reverses the old rule).** The one rule is `isBillable` (`lib/dyeing/billable.ts`); only returned goods can be free. So `createRerun` refuses goods already delivered (`leftToRerun`): otherwise they bill twice.
  - A customer invoiced in a foreign currency is refused with the reason (invoice it from the New Invoice form for now): the shipment path does this too.
  - Proven by `tests/service-rates.test.ts` (13) and `scripts/_e2e_delivery_invoice.ts` (27 checks on the dev database, including a real invoice
    that balances and posts revenue to the service's income account, no stock or on-hand change, delete frees the delivery, journal entries back to
    the starting count). **Not clicked through in a browser; migration 0164 not on production yet.**
- **Slice 3 (2026-12-21, migration `0165`, dev branch only): loss claims and the credit note.** `loss_claims`: ONE customer lot, a snapshot of
  loaded / lost / tolerance / quantity above tolerance, an agreed amount, stored status Open | Agreed | Waived | Withdrawn. Only a loss ABOVE tolerance
  on a customer's lot can be claimed (`raiseError`, re-checked by the server from `lossRowsFor`); one live claim per lot by the partial unique index
  `loss_claims_lot_unique` (`status <> 'Withdrawn'`; SQL-only), checked before a number is taken so a refused duplicate leaves no gap in `LCL-`.
  Pure `lib/dyeing/claims.ts`, db `claims-server.ts` (never touches the ledger), credit in `lib/accounting/loss-claim-credit.ts`, routes
  `/api/customer-stock/claims*` (all writes admin), page `/supply-chain/loss-claims`.
  - **"Credited" is DERIVED** from the link (`loss_claim_credit`, from `LossClaim` to the credit note), never stored: deleting the credit note with the
    ordinary `deleteDocument` frees the claim (back to Agreed) with no change to that function. A credited claim cannot be changed.
  - **The credit note is an ordinary CreditNote through `postDocument`**: one service line for the agreed amount, `goodsReturned: false` (a price credit,
    so it moves no stock), debiting the income account of the service item chosen (a non-stock item; the user picks it, as the spec says), reason `other`.
    One live credit per claim by the unique index `transaction_links_loss_claim_credit_unique`; if linking fails (two credits at once) the just-posted credit
    note is deleted again. Proven with two simultaneous credits: exactly one stands, none left behind.
  - A claim never posts by itself; waiving records that the customer accepts the loss (no cost is booked: nothing was ever ours). A foreign-currency
    customer is refused with the reason (shared `foreignCurrencyProblem`, now also used by the service invoice).
  - Proven by `tests/loss-claims.test.ts` (15) and `scripts/_e2e_loss_claims.ts` (46 checks on the dev database, including a real credit note that balances
    and debits the service's income account, no stock or on-hand change, delete frees the claim, the race, waive / reopen / withdraw / re-raise, and the
    journal entry count back to its start). **Not clicked through in a browser; migration 0165 not on production yet.**
- **Slice 4 (2026-12-21, NO migration): the customer stock statement and goods in process.** READ-ONLY and quantity-only: nothing is written, no ledger,
  no value. Pure `lib/dyeing/statement.ts` (`statementRow`, `totalsByUom`, `inProcess`), db `statement-server.ts`, routes `GET /api/customer-stock/statement`
  and `/wip` (module `customer_stock`), page `/supply-chain/customer-statement`, print `/print/customer-stock-statement`.
  - **Closing = opening + received + converted + other − released**, where `released` is what delivered goods took off the lot (`deliver_owned`
    movements) and is split into handed back (the delivery lines' `qty_out`) and process loss (the rest: the loss share released with them). One SQL pass
    over the movements of the customer's lots, dated by `coalesce(movement_date, created_at::date)`.
  - **Each row is checked against what the lot actually holds on the end date** (`remaining_qty` less anything that moved after it), so any past period is
    verified, not just "now"; a row that does not add up is flagged `balances: false` and the page and the printout say so instead of presenting it as right.
  - Totals are per unit of measure (never kg + metres). Goods in process uses the same hold rule as machine loads (first-time loads only; finished =
    loaded in finished loads less what deliveries already freed) and reports any surplus as `unexplained` rather than hiding it.
  - Proven by `tests/customer-statement.test.ts` (15) and `scripts/_e2e_customer_statement.ts` (26 checks on the dev database: four periods incl. before
    the goods arrived and after everything, every closing equal to the lot's real holding, reading wrote nothing, other customer / organisation see none of
    it, awaiting / planned / running / finished split). **Not clicked through in a browser.**
- **Not built yet**: Excel export of the statement, per-metre/per-load bases, foreign-currency service invoices and claim credits, booking an absorbed loss
  as a cost.

## Load reports (2026-12-21; Phase 6 slice 1 of `docs/prd-toll-dyeing.md`, NO migration)

READ-ONLY, quantity-only reports on machine loads that FINISHED in a period. Pure `lib/dyeing/reports.ts` (`summarise` by machine / formula /
customer, `rerunByReason`, `overall`, `hoursBetween`), db `reports-server.ts` (`loadReports`), route `GET /api/production/load-reports` (module
`manufacturing`, where machine loads live), page `/supply-chain/load-reports`. Distinct from `lib/inventory/production-performance.ts`, which reports
manufacturing orders and job work (planned vs actual) and never reads `process_batches`.

- **Loss is weighted** (total lost / total in), never a mean of percentages. **Throughput = quantity out / hours the machine ran**, measured only over
  the loads that HAVE a run time. A run under one minute (`MIN_RUN_MS`) is a Start and Finish pressed in a row and has no run time. The first version
  divided ALL output by the hours of only the timed loads and reported 6,149 kg an hour from a 500 kg winch on MSQ (2026-12-21); quantity is still
  reported in full, it just is not divided by hours it never had. Load factor = in / the machine's `max_load`.
- **A machine runs at most `parallel_units` loads at once** (2026-12-21, found by running MSQ: two loads were Running on one winch). `setLoadStatus`
  checks before the claim and again after it (`machineIsFull`, pure in `split.ts`) and puts an over-booked start back to Planned. The dyeing GET routes
  export `fetchCache = "force-no-store"`: without it the lists read stale after a post (same Next 14 caching as the EDI gateway).
- **Everything is grouped per unit of measure**: kg and metres are never summed. A re-run is a load (it used the machine and made its own loss) but its rate
  is measured against FIRST-TIME loads ("how many first-time loads had to be run again, and why"); a re-run with no reason code counts as `other`.
- A load counts in the period it finished in (`ended_at`, read in UTC). A finished load with no recorded actuals (older than 0162) is COUNTED and shown in
  a notice (`withoutFigures`), not silently dropped. Capped at 5,000 loads with a `truncated` flag. Downtime reuses `loadExtras` (stoppage minutes of the
  machine that overlapped each load).
- Proven by `tests/load-reports.test.ts` (19) and `scripts/_e2e_load_reports.ts` (19 checks on the dev database: exact per-machine and per-customer
  figures from real loads, a stoppage, a re-run, an instant load, a load with no figures, period and organisation boundaries, reading wrote nothing).
  **Not clicked through in a browser.**
- **Not built from the PRD (each needs a decision first)**: **on-time delivery against promised dates** (no promised date exists on a load, delivery or
  customer lot, so it needs a new field), **cost per kg and margin per customer** (service cost is not posted: the cost-of-service role from Phase 3 slice
  3 was never built, so a cost can only be an ESTIMATE from work-centre rates and formula quantities, and margin would be service revenue less that
  estimate), and the **customer portal** (a new public, token-protected access path).

## Dyes and chemicals are used up and costed when a load is finished (2026-12-21; the gap the MSQ run named)

A formula only worked out and PRINTED what to weigh; nothing consumed the stock or booked its cost, so margin per customer was fiction.
Migration `0166` (additive: `process_batches.consumed_at`, `ingredient_cost`, `consumption_entry_id`). Pure rules `lib/dyeing/consumption.ts`; the
ledger half is **`lib/accounting/load-ingredients.ts`**, outside `lib/dyeing` because that folder may not import the ledger.

- **Finishing a load with a formula uses its FROZEN quantities up** (`consumeOnFinish`, called by the finish route after `completeLoad`), from OUR OWN stock
  at lot cost (`planIssue` with no owner, so a customer's lot of the very same item is never offered; proven on dev with one item as both). One entry per
  load, series Production, sourceType `ProcessLoad`: Dr each item's cost account / Cr its stock account (the item's own posting group, so no new role).
- **Finishing never fails because of it.** `consumeOnFinish` never throws: a shortage comes back as `{posted:false, reason}` ("Yarn: only 104 kg of the 111 kg
  needed is available…"), the load still finishes, the finish drawer says so, and the load's screen has "Use up ingredients now" to retry once stock is in.
- **Plan, claim, post, issue, compensate** (neon-http has no transactions): everything is planned read-only first (a shortfall is refused before anything is
  written), the load is claimed by `UPDATE … WHERE consumed_at IS NULL AND status = 'Done'` so two clicks cannot use the stock twice, then the entry posts, then
  the issues commit; a failure after the entry is posted reverses the stock, removes the entry and frees the claim. No "undo" in the UI yet: a Done load is final.
- **Reports** carry `ingredientCost` and `costPerUnit`; cost per unit is over the output of the loads whose cost is KNOWN (same lesson as throughput: a load
  with no formula must not dilute it).
- Proven by `tests/load-ingredients.test.ts` (rules and source-order guards) and `scripts/_e2e_load_ingredients.ts` (20 checks on dev: exact cost 35.00 and
  30.00, balanced entry, lots and cached on-hand, customer lot untouched, second use refused, shortage refused in words and nothing claimed, retry,
  report). Its own stock is dated 2000-01-01 so FIFO takes it ahead of the dev organisation's real lots.
- **Actual weights and lot picking (2026-12-21, migration `0167`: `process_batches.ingredient_actuals` jsonb).** The operator records what was really weighed,
  lot by lot, on the load's screen (`PUT /api/production/batches/[id]/ingredients`, `saveWeighing`, UI `components/loads/weigh-ingredients.tsx`); the use-up then
  takes EXACTLY those lots and quantities (`planIssue` with `exactPicks`). An ingredient left blank is used at the plan, oldest lot first as before. The screen's
  "Suggest from plan" is earliest-expiry-first (`suggestPicks`, pure, the same rule the weigh-out sheet describes). Allowed while planned, running or finished and
  not yet used up. Each pick is checked: OUR OWN open lot, of that item, with enough free (balance less manufacturing-order allocations); a customer's lot, another
  item's lot, a used-up lot or too much is refused in words. **A quantity more than 10 % off the plan is flagged (`VARIANCE_WARN_PCT`), never blocked**: the goods
  are already in the bath. If a weighed lot no longer holds it by the time the load is used up, the use-up refuses by name and nothing is posted.
- **Cost to run: machine labour, overhead and utilities (2026-12-21, migration `0168`: `utility_rates` table + `process_batches.utility_usage`,
  `service_cost`, `service_cost_detail`).** Pure rules `lib/dyeing/service-cost.ts`, db half `service-cost-server.ts`, routes
  `/api/production/utility-rates` (admin writes) and `/batches/[id]/service-cost` (GET state, PUT usage, POST recalculate), UI
  `components/loads/service-cost-section.tsx` + `utility-rates-drawer.tsx`.
  **It is a COSTING record: NOTHING POSTS from it** (proven: journal and movement counts unchanged). Labour is already booked through payroll and overhead
  through the expenses that make it up, so an absorption entry would count it twice (same reason the equipment costing is report-only). It exists so cost per
  kg, and later margin per customer, can be worked out.
  - cost = work-centre labour + overhead rate x HOURS, plus each utility x its per-unit rate. **Hours**: what the operator entered, else the recorded run
    (a run under a minute is not a real run, `MIN_RUN_HOURS`), else the machine's standard `cycle_hours`, else none; the basis is stored so a figure resting on a
    standard says so. A utility entered with no rate is costed at nothing and NAMED (`unrated`), never hidden.
  - Worked out when the load is finished (`costOnFinish`, called by the finish route after the ingredients; never throws, so it never fails a finish), stored
    with its detail, and **recalculated at today's rates** when usage is changed on a finished load or "Recalculate" is pressed (fine because nothing posted).
    Changing a rate never moves a stored figure by itself.
  - Reports gain **Cost to run** and **Total per unit out** ((ingredients + cost to run) over the output of the loads whose cost to run is KNOWN, with the
    ingredients those same loads used, so the two halves match).
  - Proven by `tests/service-cost.test.ts` and `scripts/_e2e_service_cost.ts` (17 checks on dev).
  - **Not built**: margin per customer (revenue is on the invoice of the delivery, cost on the loads: they are not yet joined); utilities are typed in, not
    metered; one flat labour+overhead rate per machine hour (no per-operator wage, no shift rates); effluent has a rate but no treatment-cost model.
- **Margin by customer (2026-12-21, no migration)**: `/supply-chain/margin`, `GET /api/production/margin?from&to` (admins only: it shows cost). Pure
  rules `lib/dyeing/margin.ts`, read-only db half `margin-server.ts`, tests `tests/customer-margin.test.ts`. margin = invoiced revenue (net, from the
  `delivery_invoice` links on a load's delivery lines) - loss-claim credits in the period - cost of the work that revenue paid for.
  - **Cost is recognised in proportion to the output invoiced** (`billedFraction`), so a half-billed load does not read as a loss; the rest is shown as
    "Cost not yet invoiced" and is NOT in the margin. A load and its re-runs are one job (`jobOutput`) and share the job's billed share (the margin carries the
    cost of doing the job twice). Loads with no recorded cost (finished before costing existed, or no formula and no cost to run) are COUNTED and named in a
    banner: a margin that looks complete when it is not is worse than a gap. Amounts are in the books' currency (foreign-currency customers are not invoiced
    from deliveries yet). Capped at 5,000 loads (`truncated`).
  - Proven live on MSQ (production, test org): invoiced 3,295.00 (2,587.50 + 707.50), cost billed 975.00 (765 + 210), 960.00 not yet invoiced, margin 2,320.00
    (70.41 %), 4 uncosted loads flagged. **No dev e2e script** (the live MSQ run is the check); not covered: credits path live, a re-run live.
- **Right first time (RFT) and cause codes (2026-12-21, no migration)**: a block on Load Reports (`rft` in `GET /api/production/load-reports`). Pure rules
  `lib/dyeing/rft.ts`, read-only db half `rft-server.ts`, tests `tests/rft.test.ts` (25) and `scripts/_e2e_rft.ts` (12 checks on dev).
  - **Definition (also printed on the screen, so two people never read two numbers)**: of the FIRST-TIME loads that finished in the period, a load is
    **right** if no live re-run exists for it and no check on it EVER recorded a Fail; a **miss** if a live re-run exists (planned, running or done; a cancelled
    one does not count) or a check ever failed; **pending** if it is only on quality hold (counted neither way). **A failed check counts even if a later pass
    cleared it** (it needed a correction; counting only the latest result lets a touch-up hide behind its re-test). A load run again twice is ONE miss, under the
    FIRST re-run's cause. A re-run is attributed to the load it re-ran, whenever it happens, so a past period's figure can FALL later: that is the truth moving.
  - **This is a different cohort from the old "re-run %"** (`reasons`, `overall.rerunPct`: re-runs that FINISHED in the period over first-time loads). Both stay;
    the RFT block follows each first-time load forward. Do not "reconcile" them into one number.
  - **Cause codes**: `RERUN_REASONS` gained `recipe_error`, `machine_fault`, `contamination`, `goods_fault` beside the original four (stored values keep their
    meaning; all fit the 16-character column, so no migration). `RERUN_CAUSE_GROUP` says whose side a cause is on (a fault in the goods received is not a
    process failure and is labelled so). A miss with no re-run is `check_failed` ("Failed a check"). A reason is REQUIRED when a load is re-run, so there is no
    "no reason" case to decide; a stored re-run with none still counts, as "other".
  - Also fixed: `isRerunReason` used `in`, which accepted "constructor" and "toString"; it now checks own properties.
  - **Not built**: the cost of re-runs (ingredients and cost to run of re-runs as a share of total), an "adjusted" RFT that leaves out faults in the goods received
    (the cause table already separates them), and a target or threshold per customer. Not yet checked live on MSQ before merge.
- **Not built**: a formula still offers the customer's fabric as an ingredient (the issue ignores owned lots, so it would be refused as short, not misused);
  weighing is typed in, not read from a scale; a dedicated cost-of-service account role (it uses each item's own cost account, which for raw material is
  the "materials" cost of sales).

## Process tracking and loss (2026-12-21; Phase 4 of `docs/prd-toll-dyeing.md`)

Neutral terms again (multi-tenant): **finish a load** with actual quantity **in / out**, **process loss**, **tolerance**, **checks**
(Pass / Fail / Hold), **re-run** with a reason (the PRD's "re-dye", "delta E" and "fastness" stay in the PRD).
Migration `0162` (additive: six nullable `process_batches` columns, `load_checks`, `loss_tolerances`; **applied to the dev branch only**).
Rules pure in `lib/dyeing/loss.ts`, db half `lib/dyeing/tracking-server.ts`, routes under `/api/production/batches/[id]/{complete,checks,rerun}`,
`/batches/loss`, `/load-checks/[checkId]`, `/loss-tolerances`; UI in `components/loads/*` on the Machine Loads screen.

- **A load is finished with figures**: `POST .../complete {inQty, outQty, operator?, note?}` only from **Running**, claimed in the UPDATE; the
  old bare `PATCH status: Done` is refused so no load can finish with no loss figures. `outQty > 3 x inQty` is refused as a typing slip.
- **Loss is per SOURCE LOT, not per load** (`apportion`/`lotLoss`): each finished load's in and out are shared back to its lots by the
  quantity each supplied (the last absorbs rounding, so parts add back exactly). **A re-run's own loss counts, but its input is not new
  material** (`loadedQty` counts only first-time loads), so a lot's loss % is `all loss / first-time quantity`.
- **Tolerance warns, never blocks** (`loss_tolerances`: one row per customer, `party_id` NULL = organisation default; SQL-only unique index on
  `coalesce(party_id)`). Customer rule, else default, else none: with none a loss is **reported only** and never called abnormal. Verdicts:
  `within`, `abnormal` (with the quantity over), `gain`, `report`. Setting one is admin-only.
- **Quality is DERIVED, never stored** (`qualityStatus` over `load_checks`): latest result per check name (case/space-insensitive), any
  Hold = Hold, else any Fail = Failed, else all Pass = Passed, none = None. A fail is cleared by a later Pass for the same name.
  `isDeliverable(status, quality)` is the rule Phase 5 delivery must use (finished and not Hold/Failed).
- **A re-run never holds the lots again**: `allocatedByLot` (valuation.ts) and `plannedByLot` skip loads with `rerun_of_id`, because the finished
  original already holds that quantity (a Done load keeps holding). A re-run draws the same lots in the same proportions, up to what came out
  of the original less live re-runs; only a **Done** load can be re-run; it is not billable by default (billing is Phase 5, derived from `rerun_of_id`).
- **Downtime on the load board** is derived, not copied: stoppage minutes of the load's work centre overlapping `[started, finished or now]`
  (`overlapMinutes`, `production_downtime` untouched).
- Proven by `tests/process-loss.test.ts` (21) and `scripts/_e2e_process_tracking.ts` (29 checks on the dev database: finish rules, loss split,
  tolerance verdicts, derived quality, re-run link and no double hold, downtime, cross-organisation, cleanup); the earlier loads and formulas
  scripts still pass. **Not clicked through in a browser; migration 0162 not on production yet.**
- **Not built from the PRD**: measured values per check as numbers (a check's value is free text; no delta-E or limits), a check attachment,
  loss claims and credit notes (Phase 5), the delivery note's loss columns (Phase 5), a per-fabric or per-depth tolerance (flat % per
  customer only), and an operator picker (free text).

## Formulas, trials and a formula on a load (2026-12-21; Phase 3 slices 1-2 of `docs/prd-toll-dyeing.md`)

Built for a toll dyehouse but **named neutrally on purpose** (multi-tenant product; owner's rule): the UI and API say
**Formula** (a dye recipe, coating mix, seasoning blend, plating bath), **Trial** (a lab dip, a sample batch), **medium**
(the bath / carrier), **steps**, **% of load weight**. The PRD's "shade recipe / lab dip / % owf" words stay in the PRD only.
Migration `0161` (additive: `formulas`, `formula_lines`, `formula_trials`, and `process_batches.formula_id` / `formula_snapshot`;
**applied to the dev branch only**). Rules pure in `lib/formulas/formula.ts`, db half `formula-server.ts`, routes under
`/api/production/formulas*` and `/formula-trials`, screens Supply Chain → Formulas and a Formula column on Machine Loads.

- **Not the BOM**: a BOM is a quantity per batch for one output item; a formula is percentages of the *load* and amounts per
  litre of medium, versioned, per customer. Forcing it into the BOM tables would corrupt BOM semantics.
- **Versions share a code** (`FM-0001`, auto from the `Formula` series or typed); unique `(org, lower(code), version)` is a SQL-only
  index. Statuses Draft → Trial → Approved → Retired. **An approved formula is never edited** (new version = a Draft copy).
  A trial is a sample the customer answers (Pending / Approved / Adjust / Rejected); recording one puts a Draft on Trial, and
  **if any trial exists the latest must be Approved before the formula can be**. Writes are admin-only (master data, like items
  and BOMs); trials and putting a formula on a load need inventory permission. Ingredients must be stocked items.
- **Scaling** (`scaleFormula`): `% of load weight` = amount/100 x the load quantity in the load's unit; `per litre` = amount x
  (load quantity x the formula's medium ratio) in the line's own unit; each result is converted into the item's base unit, and a
  unit that cannot be converted is an **error, never a guess**. The load's unit is the machine's `load_uom`, else the unit of the
  stock it is made from.
- **Using it**: only an Approved formula, only on a **Planned** load, and a customer-specific formula only on that customer's
  load. The scaled quantities are **frozen** in `process_batches.formula_snapshot` (claimed with `status = 'Planned'` in the UPDATE, so a
  start racing it cannot get a changed snapshot); retiring or versioning the formula never moves a load's figures.
- **Weigh-out sheet** (`/print/weigh-out/[id]`): the frozen quantities by step with earliest-expiry free OWN lots (a customer's lots are
  never an ingredient source). **It reserves and consumes nothing.**
- Proven by `tests/formulas.test.ts` (20: scaling, units, validation, status rules, attach rules) and `scripts/_e2e_formulas.ts`
  (32 checks on the dev database: trial/approval gating, immutability, snapshot figures, versioning, cross-organisation, cleanup).
  **Not clicked through in a browser; migration 0161 not yet on production** (it runs in `vercel-build` on push).
- **Not built from the PRD**: allocating and consuming the ingredient lots (needs the MO allocation engine or slice 3), the cost of the
  service and `COGS_SERVICE` posting (slice 3), re-run of a load linked to the original with a reason code, a trial attachment
  (photo / swatch card), an org-level label override (e.g. show "Recipe" / "Lab dip"), `g/l` is expressed as a per-litre line with a unit.

## Lot labels and "scan a lot" (2026-12-21, dev branch; no migration)

Asked for after "internal lot numbers could also be assigned to supplier items … it helps to barcode the received items for
scanning". Every received lot ALREADY has an internal number (`inventory_lots.lot_no`, `LOT-S-`/`LOT-F-` series, unique
org-wide, kept apart from the supplier's batch in `supplier_batch_no`); what was missing was a label that carries it and a
scan that resolves it. Industry-neutral (any goods-in, any re-lotted or merged lot).

- **The barcode is the internal lot number as plain Code 128 subset B** (`code128BValues`, `lib/barcode/code128.ts`), so any
  scanner or phone app reads back exactly that text. The supplier's batch and the customer's own lot number are printed as
  TEXT only: two suppliers may print the same batch, so it can never be the key. A lot number with a character outside
  printable ASCII is refused with a message on the label, never drawn as something else.
- **Print**: `/print/lot-labels?receiptId=<id>` or `?lotIds=<id>,<id>` (`components/lot-label-sheet.tsx`, 4x2, 3x2 or 4x6
  in, chosen on the page; copies per lot, or one label per pack of N with the last carrying the remainder). Reachable from the
  Receiving list (tag icon, one receipt), Customer stock and Stock Valuation → by lot (tick lots → Print lot labels), so merged and
  re-lotted lots print like any other. Data: `GET /api/inventory/lot-labels` (read-only; a label shows the lot's size as received).
- **Scan lookup**: `GET /api/inventory/lot-lookup?code=` (`lookupLot`). The internal number names exactly one lot; only when no lot
  carries it does it try the supplier batch and then the customer's lot number, which may name several, so the field offers them
  as buttons and **never guesses**. A scanner's `]C0` prefix, control characters and case are normalised (`normaliseScan`).
- **`components/scan-lot-input.tsx`** is the one field; each screen decides what a lot means there and may answer with a
  reason it cannot use it: **Stock transfers** adds a line for that lot at the quantity it holds at the source (refuses with
  where the lot IS when it is elsewhere), **Count stock** selects the item and puts the cursor in that lot's Counted box (refuses a
  customer's lot, opening stock, a different item with entries already typed), **Manufacturing order lot picking** takes the lot
  like "Use this lot" (refuses a lot that is not offered for the material or has nothing free).
- Proven by `tests/lot-labels.test.ts` (encode/decode round trip with the check value, normalising, pack expansion, source
  guards that the server half never writes and both routes need login + Manufacturing) and a read-only dev-database check
  (exact, prefixed/lower-case, other-organisation and unknown lookups; label data; a receipt's labels). **A printed label has
  not been scanned** (same caveat as the SSCC label: print one at 100% and scan it before relying on it) and the screens were
  not clicked through in a browser.
- **Not built**: auto-opening the labels right after a receipt posts (it is an icon on the receipt row), printing straight to
  a label printer (browser print dialog only), scanning in Receiving/Shipping/Production consumption, GS1-128 label content
  (AI 10/17) beside the plain lot number, a phone-camera scanner (a keyboard-wedge or Bluetooth scanner types into the field).

## Item Ledger — the stock card (2026-11-17)

Asked after the General Ledger showed one Raw Materials line per document: "if you are not crediting Raw Materials
separately we will not be able to run a ledger of an individual item". Right, and by design (see "The GL nets
same-account lines per document"): the GL is an account-level summary with no quantities. The item-level truth is
`inventory_movements`, so the item ledger reads that, and the GL posting is left as it is.

- `/accounting/reports/item-ledger`, `GET /api/inventory/item-ledger?to&from&itemId` (Manufacturing-owned like the rest
  of `/api/inventory`). Rules pure in `lib/inventory/item-ledger.ts` (`buildItemLedgers`), db half
  `item-ledger-server.ts`, screen `components/item-ledger-report.tsx`, hub link under Stock & inventory.
- Per item: opening qty/value (summed in SQL, never loaded), each movement with date, type, document (links to the
  entry), lot, in/out, unit cost, value, running balance, closing. **Same inclusion rule as Stock vs GL: transfers are
  excluded** (they change where, never how much or cost), and the date is `coalesce(movement_date, created_at::date)`.
- **The banner ties the org's total stock to the books** (the same `stockVsGl` totals), so the two cannot part quietly.
  Checked on the Test Organization on 2026-11-17: chicken 840.00 + empanada 98.40 + salt 497.60 = 1,436.00 = the ledger.
- **A movement that carries VALUE but has no `entry_id` reads "No ledger entry"** (amber, counted in the item's closing
  row): value the books do not know about. A zero-value receipt has nothing to post, so it is NOT flagged — it shows its
  GRN number plain (the first version flagged these wrongly: the Test Organization's GRN-0006, 5,000 g of salt at no
  value, read as "stock the books do not know about" when it was only a free receipt).
- A request is capped at 5,000 movements and says so (`truncated`) instead of showing a partial balance as whole.
- Not built: export, a lot filter, per-location balances, a "this financial year" preset. Not clicked through in a
  browser (the loader was run against production read-only).

## Manufacturing order report (2026-11-16)

`GET /api/production/mos/[id]/report` returns a PDF, opened by the **Report** button in the MO drawer footer. It is
built on the Customer Statement's engine (`lib/statement-pdf.ts`'s `esc`/`monogram`/`safeLogoSrc` + `renderHtmlToPdf`),
not a second generator. A sample supplied by a customer was the idea, not the template: the page leads with the
answer (made vs plan, yield, total and per-unit cost, cycle time) and plain-language "What stood out" findings, then
output, material planned-vs-used with variance flagged past 5%, cost build-up, operation hours, completions and
lot-level traceability.

- Rules + HTML are pure in `lib/inventory/mo-report.ts` (`computeInsights`, `buildMoReportHtml`); the DB half is
  `mo-report-server.ts` (`loadMoReport`, read-only). `tests/mo-report.test.ts`.
- Costs come from the completion runs (what actually posted), never the plan. An order with no runs states that
  nothing was produced and **flags no variance** (an unstarted order would otherwise read -100% on every material).
- A material a substitute replaced shows as the substitute against ITS planned amount, not -100% on the original.
- Instants (started/finished) are shown in UTC and labelled, since the server has no viewer; due and scheduled
  dates go through `formatDateShort`.
- **Layout after review (2026-11-17)**: the header names the BOM (code · name), not the product. Materials are grouped
  (ingredients, then packaging per output pack) with the unit and a unit cost on every row; a packaging item that serves
  several packs stays ONE shared row because consumptions carry no pack. Output shows cost per pack and total cost per pack
  (plus a total). Completions label the BUILD- number as the production run reference and show the packs behind "good output".
- **Lot trace of a multi-pack run (2026-11-17)**: a run that makes several output lots consumes its materials once, and the
  trace charged EVERY lot with all of them, so each read "REVIEW · off by 49.20" against its own 49.20 value. `lotAncestors`
  now scales a production lot's consumption edges by its share of the run's output value (`lib/inventory/lot-share.ts`).
  Each lot's rolled-up cost now equals its own value; the quantities shown are that lot's attributable share (salt 0.6 g, not
  1.2 g). A SKU's own packaging is spread by that same value share, not charged exactly to its pack (consumptions carry no pack).
- **Not built / not verified**: no company address or phone (no org field carries one), no reviewer sign-off storage
  (the page prints blank signature lines), and it was rendered locally from synthetic data only, never against a real
  order or on Vercel's Chromium.

## A receipt can no longer post stock the lots do not hold (2026-11-17)

Found by a CFO-style audit of the Test Organization on production (read-only): Raw Materials GL 1,340.00 vs
stock 608.00 (`inventory_vs_gl` failed). Cause, in `postGoodsReceipt`: the journal entry posted FIRST, then lots
were created with `.catch(... return null)`. Lot numbers are unique org-wide and `GET /api/inventory/lot-suggestion`
only PEEKS the next number, so every row staged in one visit was pre-filled with the same code
(`LOT-S-000005` on all four lines of GRN-0004). The first line made a lot; the rest hit the unique index, the
failure was swallowed, and the entry kept the full debit. Lost: chicken 464 oz (232.00) and salt 250 g (500.00).

- **Fixed in `lib/inventory/receiving.ts`**: a lot number that REPEATS an earlier line of the same receipt is
  given a fresh one (blank = assigned at commit; `lib/inventory/lot-numbers.ts`, pure); a number that already
  exists in stock is refused BY NAME before anything posts; a lot that still fails to create now voids the whole
  receipt and says so, instead of being swallowed. `goods_receipt_lines.lot_no` records the number the lot
  really got. `tests/lot-numbers.test.ts` pins the rule and, at source level, that the swallow is gone.
- **Root cause also fixed at the screen**: `lib/inventory/lot-suggestion-client.ts` (`suggestLot`) asks
  `GET /api/inventory/lot-suggestion?skip=…`, which steps past numbers other unposted rows already hold
  (`peekDocNumberSkipping`). Used by the Receiving screen (per-line, per-row, ad hoc) and the Bill/Expense form.
- **Repaired on production (2026-11-17, with the owner's approval)**: GRN-0004's three lot-less lines (chicken 80
  oz and 384 oz, salt 250 g) got lots LOT-S-000008..10 through `commitReceipt`; the GL was not touched.
  `inventory_vs_gl` now passes for the Test Organization. Its MO-0001 salt consumption (5,000 g against 1.2 g
  planned, at zero cost, a workaround for the missing lot) is NOT redone: that is a void-and-redo of a posted run.
- **Still open, found not fixed**: completion warns but never stops a material used 400,000% over plan; a PO
  header stays `Open` after every line is closed or received; no unit-price sanity check (salt entered at 2.00 per
  gram); the bill-from-receipt path had no bill to test.

## Modules are tabs in the top bar; Reporting is gone (2026-12-19)

Decided with the product owner from a clickable mockup: the modules (Receivables, Payables, Supply Chain, Accounting,
Resources, PAX Console, Studio) sit **in the top bar** as icon tabs, not only in a sidebar dropdown.

- **One source of truth: `components/use-workspaces.ts`** (`useWorkspaces()`: which modules the org owns, which one the URL
  belongs to, plus the `isSharedEntity` carve-out that used to live in `sidebar.tsx`). `components/module-tabs.tsx` (header,
  `xl` and up) and the sidebar's dropdown (below `xl`) both read it, so they cannot disagree. A new module is added in the
  hook only. `tests/accounting-nav.test.ts` now reads the carve-out from the hook file.
- **Width budget**: inactive tabs are an icon tile (name on hover/`title`), the active tab keeps its label, and from `2xl`
  every tab shows its name. The global search shrinks to an icon from `xl` (full box again at `2xl`). One module or none =
  no tabs. Below `xl` nothing changed: the sidebar dropdown.
- **Reporting was removed as a module.** It duplicated Accounting Reports (same statements, provider's numbers instead of
  ours) and no organisation used it. The switcher entry, the Settings card and the `reporting` department are gone;
  `/reporting/*` and `/settings/reporting` redirect (307) to `/accounting/reports` and `/settings`. **Left in place on
  purpose, to delete later once nobody misses it**: the `app/(app)/reporting/**` pages, `/api/reporting/**`, the
  `organisations.reporting_enabled` column and the `reportingEnabled` setting (nothing reads it for navigation now).
  The provider-passthrough statements and Management P&L (P&L Structure, Profit Centers) have no menu entry any more; if an
  org on QuickBooks/Xero without native accounting needs them, fold them into Accounting → Reports rather than reviving the module.
- **Not verified in a browser** (the dev server cannot reach Neon here): tsc clean and all tests pass, but the tabs'
  spacing at 1280–1440px has not been seen live.

## Module information architecture (Phase 1a, 2026-09-06)

Six top-level modules in the workspace switcher, in this order: **Receivables,
Payables, Supply Chain, Accounting, Reporting, Studio** (`components/sidebar.tsx`'s
`WORKSPACES` array). Supply Chain and Reporting only appear when their module
gate is on (`manufacturingEnabled` / `reportingEnabled`).

**The governing rule for where anything lives** (use this for every future
placement decision, not just this rewrite): **Supply Chain owns everything
that moves physical goods or commits to moving them. Accounting owns
everything that moves money or records what already moved.** Estimates stay
in Accounting because a quote commits nothing; Purchase Orders and Sales
Orders moved OUT to Supply Chain because they're a commitment to move goods,
even though no money has moved yet.

**No sidebar or Create-menu group may be named "Other", "More" or "Misc"** (one deliberate exception: the Accounting sidebar's "Others" group, set at the product owner's explicit request on 2026-10-29 — see "Accounting sidebar: one workspace for the trade cycle").
If something doesn't obviously belong in a named group, that's a signal a
named group is missing from the design — say so and ask, don't invent a bin
to dump it in. (The Create menu's old "Other" group — Journal entry, Bank
deposit, Transfer, Bill of Materials, Manufacturing order, Production build,
Reconcile account, Add product/service, Add account, all mixed together — is
exactly the anti-pattern this rule exists to prevent.)

- **Supply Chain** (renamed from "Production" — same orange accent, same
  `manufacturing` module gate; UI-layer rename only, internal identifiers
  (`production_runs`, `/api/inventory/production`, the `BUILD-` numbering
  series) are untouched) — four sections:
  - **Purchasing**: Purchase Orders (`/accounting/trade/purchase-orders` — shared
    with Accounting, not moved), Goods Receipts (`/supply-chain/receiving`),
    Purchasing Reports (links to the shared `/accounting/reports` hub — there's
    no dedicated single page per report group, only per-report pages inside it).
  - **Manufacturing**: Production Schedule and Production Orders BOTH point at
    `/supply-chain` on purpose, not a bug — `components/mo-console.tsx` already
    IS the combined schedule/orders board, there's no separate screen for one
    without the other. Bill of Materials (`/supply-chain/bom`). "Build" — an
    ad-hoc production run against a BOM with no scheduling or allocation — was
    a separate, second entry here until it was removed (2026-09-27, see the
    "Build was removed" section below); a Manufacturing Order is now the only
    way to produce stock.
  - **Fulfilment**: Sales Orders (`/accounting/trade/sales-orders` — shared,
    not moved), Shipments (`/supply-chain/shipping`), Fulfilment Reports (same
    shared reports hub as Purchasing Reports).
  - **Inventory**: Stock Status, Lots & Movements (→ `/accounting/reports/lot-traceability`,
    the closest existing screen to a FIFO/movement audit trail — there is no
    dedicated "Lots & Movements" screen by that exact name), Products & Materials
    (`/accounting/products` — shared, not moved).
  - Old routes (`/production`, `/production/build`, `/accounting/receiving`,
    `/accounting/shipping`, `/accounting/bom`) permanently (308) redirect to
    their new `/supply-chain/*` homes (`next.config.js`) — bookmarks and old
    links keep working. `app/api/**` was NOT touched; the mobile app calls
    those routes directly.
- **Accounting**'s old "Master Data" section mixed the ledger itself with
  genuine setup/reference lists — split into **Ledger** (Journal, Opening
  Balances, Trial Balance — always-expanded, core nav, not reference data)
  and **Setup** (Chart of Accounts, Tax Rates, Classes, Locations, Cost
  Centres, Custom Fields, Employees, Products & Services — kept as the
  collapsible flyout "Master Data" used to be). **Chart of Accounts moved
  from Ledger into Setup on 2026-10-21 at the client's request** — it was
  originally called out as the one Ledger item that is "core nav, not
  reference data"; that's no longer the product decision, so don't move it
  back on the strength of this file's own earlier wording. Sales/Purchases
  sections now hold only
  Customers/Estimates and Suppliers respectively — Sales Orders, Purchase
  Orders, Shipping, Receiving and Bill of Materials all moved to Supply Chain.
  There's currently no dedicated Accounting-scoped list view for Invoices,
  Bills or Expenses as distinct screens (only the global `/invoices` AR
  screen and the `/accounting/new/[type]` create forms exist) — flagged, not
  invented, during the Phase 1a rewrite.
- **Known, deliberate duplication — NOT a bug, don't "fix" it on sight:**
  `/payables/purchase-orders` (Payables module's own PO screen) and
  `/accounting/trade/purchase-orders` (the trade-document PO, which Supply
  Chain's nav points at) are two separate, real screens over the same
  concept. Merging them is an intentional **Phase 1b** deferral, not an
  oversight discovered mid-session — don't rediscover this and "fix" it
  without that context. Payables' own PO is also the one purchase document
  type exempt from the sourcing policy check below — see that section for why.
- **Customer and Supplier are shared master data, not Accounting's to own a
  third copy of** (2026-09-06): Accounting's Sales/Purchases sections link
  `Customers`/`Suppliers` straight at Receivables' `/customers` and Payables'
  `/payables/suppliers` — the same rich list+detail screens those modules
  already have, not a separate thinner build. The old
  `/accounting/parties/customers`/`suppliers` screens (`components/party-list.tsx`'s
  `PartyList`, generic across customers/suppliers/employees) are retired for
  those two types and permanently (308) redirect to the real ones
  (`next.config.js`); `/accounting/parties/employees` is untouched — there is
  no Receivables/Payables equivalent for Employees, so that stays the one
  real screen for that type. See migration `0079_unify_parties.sql` and the
  "Accounting foundation" section below for the underlying data-model change
  this nav fix sits on top of.
- **Projects joined the same pattern (2026-09-07)**: Accounting's Sales
  section links `Projects` straight at Receivables' `/projects` (a
  customer-grouping entity, own rep/region reclassification) rather than
  building a second copy. This surfaced a real bug in the pattern:
  `components/sidebar.tsx`'s active-module detection was pure
  `pathname.startsWith(...)`, so landing on any shared entity's URL
  (`/customers`, `/payables/suppliers`, `/projects`) from Accounting
  force-switched the whole sidebar to whichever module owns that URL —
  confusing, reported as a bug. Fixed once, for all three: these paths now
  fall into the same `isChrome`-style "no module" bucket that Settings/Guide
  already used, so the sidebar keeps showing whichever module the user was
  actually in (`lastDept`) instead of snapping away. Apply this same
  treatment to any future shared-entity link, don't special-case it per
  entity.

## White-label Phase 1 — branded subdomain (2026-09-07)

Prompted by a customer request ("our name with the domain"), built as a
general per-org capability (any org, set from the admin portal), not a
one-off. Scope is deliberately narrow — a subdomain of ours, pre-auth pages
only:

- `organisations.subdomain` (nullable, unique when set) — an admin sets it
  on `/admin/customers/[orgId]` (the small subdomain editor next to the org
  ID in the header). `null` = no custom subdomain, org just uses the
  default app.
- **`middleware.ts` does NOT query the database.** `auth.config.ts` (what
  middleware's `auth()` wrapper runs on) is deliberately Edge-safe with "no
  Node.js imports (no bcrypt, no DB, no crypto)" — a constraint already in
  place before this feature and respected here. Middleware only does pure
  string parsing: for `<subdomain>.primeaccountax.com` on one of 4 pre-auth
  paths (`/login`, `/register/success`, `/forgot-password`,
  `/reset-password`), not a reserved word (`app`/`admin`/`www`/`api`/…), it
  sets a request header `x-org-subdomain`. The actual DB lookup happens
  downstream in `app/login/page.tsx` — now a server component that reads
  the header, queries `organisations` by `subdomain`, and passes
  name/logo down to the client `components/login-form.tsx`. A miss (no
  header, or no matching org) falls back to default Prime Accountax
  branding — this can never block a login.
- `next.config.js`'s `serverActions.allowedOrigins` gained a
  `"*.primeaccountax.com"` wildcard entry alongside the existing literal
  origins.
- **Manual step still required, outside this codebase**: a wildcard domain
  (`*.primeaccountax.com`) needs attaching to the Vercel project (Settings →
  Domains), plus the matching wildcard DNS record wherever
  primeaccountax.com's DNS is managed. The code changes alone don't make
  `<anything>.primeaccountax.com` resolve on the public internet — verify
  this separately before assuming a customer's subdomain actually works.
- **Deliberately out of scope, not forgotten**: outbound email branding
  (`lib/system-mailer.ts`'s `baseLayout` and every transactional email
  subject are hardcoded "Prime Accountax" globally, with no per-org
  parameter at all — a materially bigger, separate gap) and fully custom
  customer-owned domains (their own DNS + Vercel Domains API verification
  flow). The app shell itself (`components/sidebar.tsx`,
  `app/owner-portal/[token]/`) was already white-label-ready before this
  work — it already reads `orgSettings.logoUrl`/`displayName` with "Prime
  Accountax" only as the last-resort fallback.

## Modules & per-org feature gating

The product is expanding into vertical-specific functionality — Manufacturing
(BOM, production builds, job work, receiving, shipping, lot traceability) is
the first, more will follow. Every org has an `organisations.enabled_modules`
jsonb array (`db/schema.ts`) recording which `ModuleKey`s
(`lib/modules.ts` — `receivables`/`payables`/`studio`/`accounting`/
`manufacturing`/`resources`) it has access to. Existing orgs default to the
four core modules; `manufacturing` and `resources` are opt-in, assigned per
org by a platform admin via the **Modules** card on
`/admin/customers/[orgId]` (`PATCH /api/admin/organisations/[id]/modules`)
— not a self-service toggle, since each is a vertical the org has bought
into, not a preference.

- **`lib/modules.ts`** is client-safe (no `db` import) — `MODULE_KEYS`,
  `MODULES` (label/description/`core` metadata), `hasModule(enabledModules,
  key)`. Used by the sidebar (`components/sidebar.tsx`) to gate the
  Production workspace + the Accounting nav's "Manufacturing" group, and by
  the Accounting reports hub (`app/(app)/accounting/reports/page.tsx`) to
  gate the Stock/Purchasing/Sales report groups — `orgSettings.enabledModules`
  reaches both via the existing `data-provider.tsx` context (populated by
  `GET /api/org/settings`, same plumbing that already carries
  `reportingEnabled`).
- **`lib/modules-server.ts`** is server-only — `requireModule(orgId, key)`,
  mirroring `requireOrg()`'s `{ error }` return shape:
  ```ts
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  ```
  Call it in every manufacturing-only API route (`app/api/inventory/**` except
  `items`/`skus`/`supplier-skus`, which are Products & Services master data
  every org uses regardless of vertical) — this is defense in depth, not just
  hiding a nav link, so a non-manufacturing org gets a real 403 hitting the
  route directly.
- **The core four are gated too (2026-09-26).** Until then only manufacturing
  and resources were honoured: Receivables/Payables/Accounting/Studio were drawn
  unconditionally and no route checked them, so unticking one in the admin
  portal did nothing (reported on Foodready.ai: Accounting + Studio showing with
  only Receivables + Payables ticked). Now **`PAGE_OWNERS` / `API_OWNERS` in
  `lib/modules.ts` are the single answer to "which module owns this URL?"**,
  read by three places that therefore cannot disagree: the sidebar switcher
  (and its fallback when `lastDept` names a module the org lacks), the page
  guard `components/module-gate.tsx` (wraps every page in the app shell), and
  **`requireOrg()`**, which refuses an owned API route with a 403 — one choke
  point instead of a `requireModule` call per route. It learns the path from the
  `x-app-path` header that `middleware.ts` SETS on every authenticated request
  (overwriting any client value, so it can't be spoofed to dodge the check).
  - **Gate only what one module owns outright.** Much of the app is borrowed
    across modules — Customers/Suppliers/Projects, `/accounting/products`, tax
    rates, currencies, PO/SO screens, the reports hub, the document page
    `/accounting/transactions/[id]` (+ `/api/ledger/journal/[id]`), document
    posting, `/api/batch/jobs` (Receivables' bulk invoice send runs on it), and
    everything the app-wide data provider loads. Those are `owner: null`
    carve-outs, listed ABOVE the prefix they carve from (first match wins).
    Gating `/accounting/*` by prefix would break Supply Chain.
  - The Create menu hides itself when its module (Accounting, or Supply Chain on
    `/supply-chain`) is off. `reporting_enabled` is untouched.
  - `tests/module-gating.test.ts` pins the carve-outs, their ordering, that every
    rule names a path that exists (a typo gates nothing), and that the header is
    both stamped and read — each proven to fail on the real defect.
  - Production at the time: ACC, EDC and EDC London had Accounting unticked
    deliberately (`billing_audit_logs`, `organisation_modules_updated`) and zero
    native journal entries, so enforcing it removed nothing in use.
  - **The registry is now complete, not partial (2026-09-28).** `/api/production`
    (the real Manufacturing Order backend), `/api/inventory` (bar the shared
    `items`/`items/[id]`/`skus`/`supplier-skus` master data) and `/api/resources`
    were entirely missing from `API_OWNERS` — every one of their routes already
    called `requireModule()` itself, so nothing broke at runtime, but a
    bookmarked/typed URL to them (or to `/supply-chain`/`/resources`, missing
    from `PAGE_OWNERS` for the same reason) rendered with no gate at all. All
    are registered now, changing no runtime behaviour, only closing the gap.
  - **`tests/module-gating.test.ts`'s reverse-completeness check is what closes
    this class of gap for good.** The tests above only ever checked ONE
    direction — that a registered rule names a real path. They never checked
    the reverse: that every real route under `app/api/**/route.ts` and
    `app/(app)/**/page.tsx` is accounted for. It now globs both trees and
    requires each real route to be either matched by a `PAGE_OWNERS`/
    `API_OWNERS` rule (owned or explicit `owner: null`) or named in the test's
    own `UNOWNED_API`/`UNOWNED_PAGES` allowlist, each entry a `{ path, why }`
    pair — no bare strings, every entry must justify itself. Also asserted:
    every OWNED api route calls `requireOrg`/`requireModule`/`requireReadScope`/
    `verifyOAuthState` somewhere in its source (so a future registered-but-
    unenforced route is caught too), no allowlist entry is stale (matches no
    real route), and no allowlist entry is an ancestor of an owned rule's path
    (a broad entry like `/api/mobile` must never be able to shadow a more
    specific path registered as owned later). All were proven against the
    pre-fix registry first — the reverse check correctly reported every one of
    `/api/production/*`, `/api/inventory/*` (bar the four master-data routes),
    `/api/resources/*`, `/supply-chain/*` and `/resources/*` as unaccounted for
    before the registry entries above were added.
  - **`/api/mobile` is in the allowlist, deliberately deferred, not gated.**
    The mobile client has no module-awareness yet — gating it now would break
    the mobile Receivables screen for any org with that module disabled, since
    the client never checks `enabledModules` before calling these routes. A
    companion mobile-client fix is required before `/api/mobile/**` can be
    safely added to `API_OWNERS`; don't gate it without that fix landing first.
  - `findRule(rules, pathname)` (`lib/modules.ts`) is the shared path-matcher
    both `moduleForPage`/`moduleForApi` and the reverse-completeness test use —
    written once so the test's notion of "matches a rule" can never drift from
    the real runtime lookup.
- **Keep the two files separate.** `lib/modules-server.ts` imports `db` —
  importing that from a client component would bundle server code into the
  client. Anything a client component needs (the admin modules card, the
  sidebar, the reports hub) must come from `lib/modules.ts` only.
- `organisations.reporting_enabled` (the original, one-off precedent for this
  pattern — a self-service boolean toggled in Settings, checked ad hoc in one
  API route and one nav spot) is intentionally **not** folded into this
  registry — it's a separate, working, unrelated feature. Don't extend it
  further; new gated features should use the module registry instead.

## Resource Management module (Phase 1: capacity & scheduling, 2026-09-09)

Requested explicitly as a NEW module, with an explicit constraint to check
first: "ensure you are not duplicating any existing thing, as we already
have projects in place." An audit confirmed `projects` is a pure
customer/invoice-grouping label (no dates/budget/resource columns),
`employees` is pure contact master-data, `reps` is a sales-collections
hierarchy, and `job_work_orders`/`manufacturing_orders`/`production_runs`
track quantities and only a `createdBy` audit stamp — nothing anywhere
modeled people/equipment capacity, scheduling, or allocation. This module
is additive, not a rebuild.

- **`resources`** (`db/schema.ts`) — a bookable person or piece of
  equipment. `type` discriminates `person`/`equipment`. `employeeId`
  (nullable) LINKS a person resource to an existing `employees` row rather
  than re-storing name/email — the resource always keeps its own `name` too
  so equipment (and a person whose linked employee is later removed) still
  displays correctly. `dailyCapacity` is hours/day for a person or
  slots/day for equipment (usually 1 = exclusive booking).
- **`resource_assignments`** — books one resource against a Project,
  Manufacturing Order, or Job Work order over a `[startDate, endDate]`
  range (`endDate` null = open-ended) at some `allocationPercent` of the
  resource's capacity. `assignableType`/`assignableId` is a **no-FK
  polymorphic reference**, same tradeoff as `transactionLinks.fromType/
  fromId` — adding a fourth assignable type later (e.g. Sales Orders) is a
  one-line addition to the type list, not a schema change. Over-allocation
  (>100% of capacity on an overlapping range) is computed at query time in
  `GET /api/resources/assignments`, not stored.
- **Module key `resources`** (`lib/modules.ts`) — opt-in, same precedent as
  `manufacturing`. The admin Modules card picks it up automatically (it
  iterates `MODULE_KEYS` generically, no per-key admin code).
- **Phase 1 is scheduling-only.** Time-tracking (actual hours logged) and
  any billing integration (billable time → invoice line) are explicitly
  deferred to a later phase — don't build them in without a fresh ask, the
  Phase 1 data model doesn't carry a rate or a billable flag.
- **UI**: a new top-level workspace (`components/sidebar.tsx`, pink accent,
  `CalendarClock` icon) — Resource Board (`/resources/board`, a from-scratch
  date-axis grid; confirmed no prior calendar/gantt component existed
  anywhere to adapt — `mo-console.tsx` is a status Kanban, not a date
  grid) and a collapsible Setup group (People, Equipment —
  `components/resource-list.tsx`, one component parameterized by `type`).
  `components/assigned-resources-panel.tsx` is a small read-only panel
  (module-gated, renders nothing if `resources` isn't enabled) added to a
  Project's detail page and reusable on MO/Job Work detail pages later.

## Stripe recurring billing — invoice-first two-step flow (2026-09-09)

A real customer invoice (14-day terms configured in the admin form) showed
Stripe's due date as the same day it was issued, and was later voided by
Stripe — root-caused against Stripe's own API docs, not guessed:

- **`days_until_due` only applies when `collection_method='send_invoice'`.**
  The old subscription-mode code
  (`app/api/admin/billing/create-invoice/route.ts`) created the Stripe
  subscription with `collection_method:'charge_automatically'` and never
  passed `days_until_due` at all — the admin form's "Payment terms" field
  was silently discarded for Recurring mode (it only ever reached the
  one-off branch).
- **The real bug, and the reason the invoice was voided**: Stripe's docs
  state, verbatim, for a `charge_automatically` subscription: "If the first
  invoice is not paid within **23 hours**, the subscription transitions to
  `incomplete_expired`. This is a terminal status, the open invoice will be
  voided and no further invoices will be generated." Nothing to do with the
  14-day field — it's fixed Stripe behavior for that collection method, and
  it isn't configurable away. `due_date`/`collection_method` also "can only
  be updated on `draft` invoices," so an already-finalized invoice like this
  one can't be patched after the fact — that's a manual/support matter, not
  a code fix.
- **Fix — two-step "invoice first, subscribe after payment"**, since a
  `send_invoice`-collected invoice and a `charge_automatically` subscription
  can't be the same object (and Stripe activates `send_invoice`
  subscriptions immediately regardless of payment, which would break
  `activateOrgOnPayment`'s payment-gated access):
  1. **`create-invoice` route, subscription mode**: creates a **standalone**
     Stripe invoice (`collection_method:'send_invoice'`, real
     `days_until_due`) for the first period's amount — same shape as the
     one-off branch (`invoices.create` → `invoiceItems.create` →
     `finalizeInvoice` → `sendInvoice`). Our `subscriptions` row is inserted
     as before (`status:'incomplete'`), but **no Stripe subscription object
     exists yet** — nothing for Stripe to auto-expire in 23 hours, and
     nothing for an admin to accidentally auto-cancel by voiding (see the
     `[id]/create-invoice/route.ts` comment below — that landmine no longer
     applies to invoices created after this fix).
  2. **`app/api/webhooks/stripe/route.ts`'s `invoice.paid` handler**: when
     the paid invoice carries `metadata.purpose ===
     'subscription_first_invoice'`, it retrieves the PaymentIntent's
     payment method, sets it as the customer's default, and creates the
     REAL subscription (`collection_method:'charge_automatically'`,
     `default_payment_method` set explicitly, `trial_end` one interval out
     so the period already paid for manually isn't billed again — the
     subscription just starts `trialing` and auto-charges cleanly at
     period 2). `activateOrgOnPayment` already runs unconditionally later
     in the same handler, so access-gating is untouched.
- **Guard against a second subscription**: if an org already has a live
  Stripe subscription when "Create Stripe invoice" is used again, the route
  now returns a 400 pointing at `/api/admin/subscriptions/[id]/create-invoice`
  (the existing "generate a new invoice for an existing subscription" tool)
  instead of silently starting a competing one. A dead subscription
  (`canceled`/`incomplete_expired`) doesn't block — it's cleared and a fresh
  invoice is issued.

### Hardening pass after a real incident — ACC stuck for a month (2026-10-14)

ACC paid its first invoice Sep 10, 2026; no recurring subscription was ever
created, and nobody noticed until Oct 8 — because every failure in this path
was swallowed with `console.error` only, so `stripeWebhookEvents.status`
still showed "processed" and `webhook-health` reported a clean delivery. Root
cause was simpler than a code bug: ACC never ticked "save my payment info" on
Stripe's Hosted Invoice Page, so no reusable payment method was ever attached
to the customer — by default (accounts created after 2026-05-30), Stripe
does **not** save a one-time invoice payment method unless the customer
explicitly opts in, or the account sets `hosted_payment_method_save` to
"always" (Settings → Billing → Invoices → turn off "Ask customers before
saving"). **That account setting is the actual fix for future customers —
code cannot force it per-invoice.**

What changed, so the next occurrence (for ACC or anyone) is visible and
recoverable instead of silent:

- **Every subscription-sync catch block now writes to `billing_audit_logs`,
  not just `console.error`** — both the `subscription_first_invoice` path
  (`subscription_activation_failed`) and the generic
  `customer.subscription.created`/`.updated` sync (`subscription_sync_failed`,
  added 2026-10-14 — it had the identical silent-failure shape and nobody had
  hit it yet by luck, not by design).
- **A Subscription Schedule (`sub_sched_...`) is a different Stripe object
  from a Subscription (`sub_...`), and this bit us directly**: scheduling a
  future-dated subscription from Stripe Dashboard (ACC, started 2026-11-09,
  to avoid double-billing the already-paid Sep10→Nov8 period) gives you the
  schedule's id, not the subscription's — the real Subscription doesn't exist
  (`schedule.subscription` is `null`) until the schedule actually activates.
  The admin **"Link Stripe subscription"** tool
  (`/api/admin/billing/org/:orgId/link-subscription`,
  `/admin/customers/[orgId]`) now accepts either id: given a schedule id, it
  resolves to the real subscription if started, or returns a clear "hasn't
  started yet, come back after DATE" error instead of a generic 404.
  `subscription_schedule.created` is also now logged to the audit trail on
  arrival, so a schedule created directly in Stripe doesn't need a one-off
  script to leave a record of it.
- **The generic `customer.subscription.created`/`.updated` webhook handler is
  what's actually relied on to self-heal a Dashboard-created subscription or
  schedule activation** — it already matched any subscription to an org by
  `stripeCustomerId` (not just ones from our own `create-invoice` flow), so in
  most cases no manual "Link" step should even be needed once the real
  subscription exists; it's a safety net, not the primary path.
- **A client cannot see or submit a self-serve cancellation request anymore**
  (Settings → Billing) — product decision, separate from the above but part
  of the same hardening pass. Ending a subscription is now exclusively an
  admin-portal action (`/admin/customers/[orgId]`'s "Cancel & revoke").
  `/api/billing/cancel-request` still exists and is still role-gated, just
  unreachable from any UI now.
- **Full Access (`company_user`) can view billing, pay, manage the payment
  method, and view invoices** — it could not before, which was inconsistent
  with that role's own stated description ("can do everything except create
  or delete users"). Cancelling stays `company_admin`/`super_admin` only.
- **The client-facing invoice list hid voided invoices and fixed a real
  display bug**: it was showing `amount_paid` as "the amount" — which is
  correctly `$0.00` on an invoice nobody has paid yet, so every new Open
  invoice displayed as $0.00. Now shows `total` (the actual invoice amount,
  correct regardless of status) plus, once paid, the real payment amount and
  date separately.

## "Last Email Ref" showed a ref that was never actually emailed (2026-10-21)

Reported by the client: the board's "Last Email Ref" column showed
`AR-261006-BMY5` for an invoice, but that string appears nowhere in their
inbox — the real email (confirmed via the invoice's Activity log) carried
`AR-261006-GOMK` in its subject instead.

Root cause: `components/send-invoices-modal.tsx` (the "Send invoices" bulk
composer) built its default subject as `` `Open Invoices — Ref ${baseRef}` ``
where `baseRef = genEmailRef()` ran **in the browser**. That literal ref was
sent to the server as plain subject text. The server
(`lib/bulk-send.ts`'s `sendGroupEmail`) then generated its **own**, unrelated
`ref = genEmailRef()` per recipient group and stored *that* as the
communication's `refNumber` — the field the board's "Last Email Ref" column
reads (`app/(app)/board/page.tsx`'s `lastSentByInv`). Since
`fillTemplate` (`lib/email-template.ts`) only substitutes a literal `{ref}`
token — and the client had already expanded it to plain text, not a token —
the subject that actually went out kept the browser's ref, while the
dashboard recorded a ref that was never printed anywhere a customer could see
it. For a multi-customer bulk send this was worse: every recipient's subject
carried the *same* client-generated ref, while each got a *different*
`refNumber` recorded against their own invoices.
- **Fix**: the modal's default subject now reads
  `` `Open Invoices — Ref {ref}` `` — a live placeholder, resolved
  server-side by the same `fillTemplate` call that already fills it in before
  sending, using the exact `ref` value that gets stored as `refNumber`. No
  ref is ever generated client-side any more. `tests/email-ref-template.test.ts`
  pins this (asserts the component source never reintroduces
  `genEmailRef()`/a baked `${baseRef}`, and that `fillTemplate` resolves the
  placeholder the same way the server does when sending).
- **Not affected**: `lib/bulk-send.ts`/`inngest/functions/chase.ts` (ref
  generated once, used identically in both the subject and `refNumber`) and
  `components/feature.tsx`'s free-text composer (same single-generation
  pattern) were already self-consistent — this bug was isolated to the one
  path that pre-baked a ref into a default subject string before handing it
  to the server.

## AR invoice emails — QBO "Pay online" link (2026-09-09)

Reported: invoices sent directly from QuickBooks Online carry a clickable
"Review and pay" link; the same invoice re-sent from this app (chase emails,
the AI chat "send invoices" command) did not. Root cause: every AR-email
path attaches the raw PDF pulled from QBO/Xero's plain PDF-export endpoint
— a different artifact from QBO's own emailed "online invoice" page, and one
that never carries a payment link. The only link this app ever added was
our own portal (`lib/portal.ts`'s `createPortalToken` → `/portal/[token]`,
rendered by `lib/ar-email.ts`'s `portalButton`) — which only supports
promise-to-pay/dispute, **not payment**; it was never meant to be a payment
link, and isn't one.

Fixed by surfacing QBO's own link rather than building payment collection
ourselves (that's a materially bigger, separate feature — Stripe
Checkout/Payment Links for AR invoices, needed for Xero/native orgs too —
deliberately out of scope here):

- **`lib/qbo-token.ts`'s `fetchQboInvoiceLink(orgId, invoice)`** — QBO only
  returns `Invoice.InvoiceLink` when a single-invoice GET explicitly asks for
  it via `?include=invoiceLink`; it is **never** present on a bulk `/query`
  response (confirmed against Intuit's docs), so this is one extra
  per-invoice GET, done only at send time — not during the routine
  `lib/qbo-sync.ts` sync, and no new schema column. Returns `null` (silently
  — email still sends without the button) when QBO Online
  Invoicing/Payments isn't enabled for the org, the invoice has no billing
  email, or it's a Xero/native/credit-memo invoice — this is QBO-only, by
  the same scoping decision as the fix itself.
- **`lib/ar-email.ts`'s `ArEmailRow.payUrl`** — the shared branded template
  renders a small "Pay online →" link under the balance when present; `null`
  renders exactly as before this existed.
- Wired into the four automated AR-email send paths that already share this
  template and an existing PDF-fetch loop: `app/api/chat/route.ts`,
  `inngest/functions/chase.ts` (daily chase), `app/api/cron/route.ts`
  (legacy chase), `app/api/cron/trigger/route.ts` (manual trigger — skips
  the fetch in `dryRun`, matching how it already skips PDF attachments).
- **There are SEVEN send paths, not four — grep `renderInvoiceEmail` before
  assuming you've covered them.** The first fix wired only the four
  server-side ones and shipped, and the customer still saw no button,
  because the paths they actually use render the branded template
  **client-side**, in the browser, where there is no QBO token:
  `components/send-invoices-modal.tsx` (the "Send invoices" modal) and the
  bulk sender in `components/feature.tsx`. Both now fetch links first from
  **`POST /api/invoices/pay-links`** (bulk sibling of the single-invoice
  route; org- and rep-scoped) and pass `payUrl` per row — the same
  fetch-before-render they already did for the portal token.
- The seventh is the free-text composer (`EmailComposer`), which sends
  whatever the user typed with no branded table at all. Rather than push
  HTML into a textarea the user edits, **`app/api/email/send/route.ts`
  appends the pay button server-side** when the email names a single
  `invoiceId` — and skips it when the body already contains that URL, so
  the branded senders (which draw their own per-row buttons) don't end up
  with two. That makes it the safety net for any future caller too.
### Multi-tenant: orgs that can't (or won't) take online payments

Two real clients, opposite needs: one has QuickBooks Payments on and wants
"Pay now" everywhere; the other doesn't, and a pay button would mislead
their customers. Handled on two levels:

- **Self-gating by default — no config.** QBO only mints an `InvoiceLink`
  when the company has online payments enabled, so a non-payments org gets
  `null` everywhere. Every surface hides the *whole* affordance rather than
  rendering a dead one: `anyPay` drops the email column
  (`lib/ar-email.ts`), `anyPayable` drops the portal column
  (`app/portal/[token]/page.tsx`), `stampQboPayButton` returns the PDF
  untouched, and `/api/email/send` appends nothing. Enable payments in QBO
  and buttons appear on their own; disable and they vanish.
- **`organisations.pay_links_enabled`** (migration `0082`, default **true**)
  is an opt-OUT for the org that *can* take online payments but would rather
  customers didn't self-pay. Deliberately not opt-in: an opt-in toggle
  invites "I switched it on and still see nothing" tickets, because QBO
  won't issue links regardless unless payments are enabled there.
- **Enforce it at the choke point, not per surface.** Every path
  (emails, PDFs, portal, pay-links endpoints) resolves links through
  `fetchQboInvoicePayInfo`, so the org opt-out and the company-payments
  check live there and cover all seven send paths at once. Don't re-check
  in individual surfaces.
- **Cost control matters here.** Before this, we asked QBO for a link once
  *per invoice* even for orgs that can never have one — a chase run burned
  one call per invoice and a portal load up to 20, against that company's
  QBO rate limit, for nothing. Both the org flag and the company
  `ETransactionPaymentEnabled` preference are now cached in-process (60s /
  10min) and short-circuit before any per-invoice call.
- The internal "Pay online" button on the invoice detail page is hidden when
  the org opts out; the QBO-disabled case still shows it but explains itself
  via `PAY_LINK_MESSAGES`.

- **The customer-facing portal** (`app/portal/[token]/`) had no way to pay
  at all — it only ever offered "promise a date" or "raise a query", which
  is what the portal button in the email leads to. `GET
  /api/portal/[token]` now returns `payUrl` per open invoice (resolved in
  parallel, capped at 20 since it's a public endpoint) and the page renders
  a "Pay now" column beside the PDF one. The column is hidden entirely when
  nothing is payable, so a Xero/native org's portal is unchanged.
- `app/(app)/invoices/[id]/page.tsx`'s "Download PDF" button has a sibling
  **"Pay online"** button (`GET /api/invoices/[id]/pay-link`) that opens
  QBO's hosted payment page directly.

### The PDF itself — stamped, not left to QBO (2026-09-10)

**A correction to an earlier claim in this file**: it previously said the
downloaded PDF "can never carry this link". That was asserted without
verification and it's wrong — a customer demonstrated that a PDF downloaded
from QBO's own UI *does* show a payment link, while the same invoice
downloaded from this app didn't. Don't re-derive the old conclusion.

We don't control how QBO renders its `/invoice/{id}/pdf` export, so rather
than depend on it, **we stamp the button on ourselves**:

- **`lib/qbo-pay-button.ts`'s `stampPayButtonOnPdf(pdf, payUrl)`** — draws a
  green "Review and pay online" button with `pdf-lib` (already used by
  `lib/statement-pdf.ts` / `lib/approval-pdf.ts`) on an opaque white
  backdrop, plus a real `/Link` annotation over it so it's clickable — the
  drawn rectangle alone is just ink. **Idempotent**: re-stamping a PDF that
  already carries the same URI is a no-op, because these buffers pass
  through several layers (fetch → attach → send). Returns the PDF
  *unchanged* on any error — a missing button is a disappointment, a
  corrupted invoice PDF is an incident.
- **Placement is found, not assumed.** It sits immediately left of the
  "Balance due" figure (a button in the footer read as an afterthought), and
  that block moves down the page as line items are added — so there is no
  safe fixed coordinate. `pdf-lib` can only write, not read, so **`unpdf`**
  (serverless-friendly pdfjs build) extracts page text to locate the label;
  it matches `balance due`/`amount due`/`total due`, handles the label being
  split across runs ("BALANCE" + "DUE"), and searches every page since
  totals land on the last one. Text-item coordinates come back in the *same*
  space pdf-lib draws in (bottom-left origin, y = baseline) — verified
  empirically with a probe, no viewport transform. If the label isn't found,
  or extraction throws, it falls back to the old bottom-margin position, so
  a button always appears.
- **`unpdf` is in `serverComponentsExternalPackages`** (`next.config.js`).
  Its bundled pdfjs uses `import.meta` directly, which webpack flags as a
  "Critical dependency" warning and risks breaking at runtime if bundled —
  keep it a real Node import.
- **`lib/qbo-token.ts`'s `stampQboPayButton(orgId, invoice, pdf)`** resolves
  the link then stamps. `fetchQboInvoicePdf` now does this **by default**
  (opt out with `{ payButton: false }`), which covers the chase crons,
  Inngest chase, owner notifications and the bulk ZIP in one place. The
  three routes that fetch QBO PDFs inline rather than via that helper —
  `app/api/invoices/[id]/pdf/route.ts` (the detail-page download),
  `app/api/email/send/route.ts` (composer attachments) and
  `app/api/chat/route.ts` — call it explicitly.
- **Why a link is missing is now reported, not shrugged at.** Intuit's docs
  give three preconditions: the company must be payments-enabled
  (`Preferences.SalesFormsPrefs.ETransactionPaymentEnabled`), the invoice's
  `AllowOnlineCreditCardPayment`/`AllowOnlineACHPayment` must be set, and the
  invoice needs a valid `BillEmail`. `fetchQboInvoicePayInfo` checks all
  three and returns a `QboPayLinkReason`, which the invoice page turns into
  an actionable message (`PAY_LINK_MESSAGES`) — each precondition has a
  different fix, so "no link available" was a dead end.

## ⚠️ Gotchas that have bitten us

- **A native `<select>`'s OPTION POPUP is NOT controlled by the CSS
  `color-scheme` property the way it's commonly assumed to be — it is NOT
  controlled by Tailwind classes either.** Added `color-scheme: dark`/`light`
  to `app/globals.css` first (2026-10-23) on the assumption that would fix a
  reported white dropdown on the dark theme ("Count in" pack-unit picker on
  Receiving); it didn't — the report came back "drop still not fixed" with
  the fix already live. **The real rule, confirmed against Firefox's own bug
  tracker and matching Chrome/Windows in practice: the popup's light/dark
  rendering is inferred from the SELECT ELEMENT'S OWN `background-color`,
  not from `color-scheme`.** `form-kit.tsx`'s `QtyUnitField` had its unit
  `<select>` set to `bg-transparent` (it sits on a shell that draws the real
  background), so the element had nothing dark to report and the browser
  fell back to its light default, even though `color-scheme` was correctly
  set and the control visually looked dark. Fixed by giving the select an
  explicit, opaque `bg-stone-950` — visually identical, since the shell
  behind it was already that colour, but now the SELECT ITSELF truthfully
  reports it. **Check every native `<select>` this way, not with
  `color-scheme`, if one ever renders its popup off-theme again** — the
  `color-scheme` property is still correct to keep (it governs scrollbars,
  date pickers, and is the right signal to set regardless), it just isn't
  the lever for this specific symptom.
- **neon-http has NO transactions.** `db.transaction()` throws. Use
  pre-validation + a single multi-row statement, or compensating deletes with
  loud error logs. Never assume atomicity across statements.
- **Hand-written migrations** in `db/migrations/` need `--> statement-breakpoint`
  between statements, and the `meta/_journal.json` entry's `when` must be
  GREATER than the previous (drizzle skips entries with an older/equal `when` —
  this silently dropped a table in prod once). Latest is `0206` at `when` `1801000400000`;
  keep incrementing. (Keep this line current — it sat at
  "0025" for 50 migrations once already, which is worse than no note.)
  **Each chunk between breakpoints must be exactly ONE command** — neon-http
  sends each as a PREPARED statement and Postgres rejects two with
  `cannot insert multiple commands into a prepared statement`. A `DO $$ … $$`
  block counts as one however many semicolons it contains. This failed the 0087
  deploy: two blocks were appended with no breakpoint between them, every test
  passed, tsc was clean, and it died in `vercel-build` AFTER the push — because
  migrations run during the build. `tests/architecture.test.ts` now guards all
  three properties (one command per chunk, strictly increasing `when`,
  journal/file correspondence), proven to fail on the real defect.
  Two pre-existing violations are grandfathered by name, deliberately: 0016/0017
  carry `when` values older than 0015 and were skipped (hence
  `0085_heal_skipped_0016_0017`), and `0018_invoice_escalation.sql` is on disk
  but absent from the journal, so it has never run — its columns reached prod by
  hand or `drizzle-kit push`. **Do not "fix" 0018 by adding it**: its bare
  `ADD COLUMN` statements would fail against a database that already has those
  columns, and migrations run inside `vercel-build`, so that breaks every future
  deploy rather than one.
- **Tailwind `content` globs must include `lib/**`** — classes defined in shared
  lib files were silently unstyled until it was added.
- **`npm run db:verify` proves a database matches `db/schema.ts`** — run it
  after every migration instead of trusting the migrator's ✓.
  `scripts/verify-schema.ts` walks every table and column drizzle declares and
  asks the database whether it really has them, at the right width and
  nullability. It is READ-ONLY (information_schema + the drizzle journal), so
  pointing it at production is the intended use:
  `npm run db:verify -- --env .env.production.vercel`. It catches both documented
  failure modes — a column the app writes that no migration ever created, and a
  column NARROWER than the code believes (the 0088 truncation class) — neither of
  which `tsc` or the unit suite can see. Not in CI: CI has no database.
  It knows 0016/0017 are permanently skipped and reports them as expected, and
  it skips nullability on VIEWS (`customers`/`ap_suppliers`), because Postgres
  reports every view column as nullable regardless of the underlying table.
- **There is ONE Neon project, `raspy-credit-72518363`, with TWO branches** —
  and they are not two projects, which an earlier version of this note got
  wrong and cost a session of confusion:
  - **`production`** (default) / `br-autumn-bird-abruo99q` / endpoint
    **`ep-royal-rice-abr9rxnv`** — **PRODUCTION**. 6 orgs, ~18k invoices, includes **ACC (A Continuous
    Charity)** and **Aberny**, which exist NOWHERE else. Reached by
    `.env.production.vercel` (whose `DATABASE_URL` is a Vercel *Secret* and so
    pulls as empty or `[SENSITIVE]` — the usable string is
    `DATABASE_URL_UNPOOLED`).
  - **`vercel-dev`** / `br-snowy-feather-abkp51u5` / endpoint
    **`ep-ancient-math-ab44z2jn`** — a stale copy, ~10 migrations behind, holding its own convincing-looking
    data (9 orgs, an older EDC, a `Shirt - Black` with SKUs that production's
    `T-Shirt - Black - M` never had). This is what `.env.local` points at.
  - **Deleting the PROJECT destroys production.** `vercel-dev` is a Vercel-
    created dev fork, so the fix for its drift is **Reset from parent**, not
    deletion — that keeps the endpoint, so `.env.local` and the Vercel dev
    environment keep working while the data and schema become current again.
  - The `preview/*` branches are created by the Vercel-Neon integration and are
    paired with per-branch `DATABASE_URL` env vars in Vercel. **Idle is not
    abandoned**: all three of their git branches still exist, so deleting a
    Neon branch would break the next preview deploy of that branch at
    `db:migrate`. Let the integration retire them when the git branch goes.
- **`npm run db:whoami` answers "which database is this?" in one command**
  (`scripts/db-identity.ts`). Neon exposes `neon.endpoint_id`,
  `neon.project_id` and `neon.branch_id` as ordinary Postgres settings, so the
  identity is readable over the same connection — no console or API key. The
  same block heads every `db:verify` run. **Use it before drawing any
  conclusion from a query or a screenshot**: two branches with overlapping real
  data have already been mistaken for each other more than once, including a
  "why did this item lose its SKUs?" investigation that turned out to be two
  different items in two different branches.
- **A bill in the GL with no Payables row** (posted before `bridgeNativeBill`
  existed) is invisible to Payables and aged payables. `ap_posted_unbridged` in
  the reconcile flags it; `scripts/rebridge-bills.ts` (dry run by default)
  mirrors it from the entry's own `sourcePayload`. Run for AM MERCHADISING on
  2026-09-25 (BILL-0001..0003, 23,000) — every reconcile check now passes
  there. BILL-0004 (the PO→Bill double count, GAP_REPORT §C) is still in its
  books by design: historic errors are reported, not rewritten.
- **Known, latent, not yet fixed**: `user_organisations.user_id`/`org_id` are
  NOT NULL in `db/schema.ts` but nullable in production. No bad data exists
  (28 rows, 0 nulls, 0 orphans), so it is a missing constraint rather than an
  incident, and tightening it is safe whenever a migration next touches it.
- Test migrations/backfills on a **Neon branch** before prod. Don't run
  destructive steps (NOT NULL, deletions) until a backfill is verified on prod.
- **`.env.local` can be many migrations behind production — verify before
  believing a local query.** A local DB here was missing 6 applied migrations
  while `vercel inspect --logs` truthfully reported "✓ Migrations applied"
  (to the real DB). Because the stale copy still held real-looking org data,
  a whole set of reconciliation findings looked credible and were wrong. Check
  `select max(created_at) from drizzle.__drizzle_migrations` against
  `meta/_journal.json`, or just use the in-app path (`/admin/reconcile`) which
  always runs server-side against production.
- **`invoices.source` / `ap_bills.source` do NOT reliably mean "native".**
  Both default to `'native'` and the provider syncs don't consistently
  overwrite them, so thousands of QBO/Xero-synced rows are labelled native
  while carrying a `qbo_id`. To tell ours from theirs use
  `journal_entry_id`/`entry_id` (ours) and the provider id columns (theirs).
  Filtering on `source` turns any ledger report into noise.

## Accounting foundation — invariants to preserve

The native transaction model is **already QBO-shaped**: `journal_entries` IS
the transaction header (`sourceType` is the `txn_type` discriminator, plus
`docNumber`/`dueDate`/`reference`/`txnNo`/`entryNumber`/`status`/
`sourcePayload`) and `journal_lines` ARE the typed lines, carrying full
dimensions (class/location/cost-centre/customer/project, QBO's Entity ref as
`nameType`/`nameId`/`nameLabel`, plus currency/exchangeRate/fx). There is no
need for separate `transactions`/`transaction_lines` tables. `lib/ledger.ts`'s
`postJournalEntry` is the single GL writer — immutable, reversal-only, which
is *stricter* than QBO's silent-edit-plus-SyncToken model. Adopt QBO's shape;
do not adopt its wire quirks (sparse updates, `Line`-append-on-update,
create-only `Balance`) — those belong quarantined in the sync/batch adapters.

- **One path per document type.** A document must have exactly one creation
  path, and it must post. Payables' bill endpoint used to insert a lines-less
  `ap_bills` header that never reached the GL (a liability visible in the UI
  and absent from the books); it's gone. Native bills post via `postDocument`
  and are mirrored into `ap_bills` by `bridgeNativeBill`; provider-synced
  bills are NOT posted (their ledger lives in QBO/Xero — posting ours
  double-counts).
- **The bridges must never fail silently.** `bridgeNativeInvoice` /
  `bridgeNativeBill` mirror a posted GL entry into the collections/Payables
  modules. `bridgeNativeInvoice` used to `return` quietly without a
  `partyId`, which left an invoice in the A/R control account with no
  receivable row — invisible to collections and AR aging. An Invoice now
  *requires* a picked customer (QBO mandates `CustomerRef` for the same
  reason) and the bridge logs loudly.
- **Derived state has exactly one writer.** `invoices.paid`/`paymentStatus`
  are a CACHE of the settlement links graph, written only by
  `syncNativeInvoicePaid` (native) or the provider sync (mirrored). It once
  had four competing writers, including a route that added to `paid` with no
  link, no journal entry and no cash account. `paidAt` must come from the
  settling document's `entryDate`, never `new Date()` — stamping "today"
  corrupts every historical-dated AR aging run.
- **Prove it, don't assert it.** `lib/accounting/reconcile.ts` checks, per
  org: entries balance; A/R and A/P control accounts agree with their
  subledgers; nothing is posted-but-missing-from-its-subledger; nothing is
  off-ledger; `invoices.paid` agrees with the links graph. Surfaced at
  `/admin/reconcile` (runs server-side against production) and as
  `scripts/reconcile-foundation.ts` for CI (exit 1 on failure). Run it after
  any change to posting, bridging or settlement.
- **Two settlement graphs — but ALREADY BRIDGED on the read side (corrected
  2026-09-13; the old note here said otherwise and cost a session a wrongly
  planned migration).** `transaction_links` (native, `numeric`) and
  `payment_applications` (QBO-mirror, `real`, raw-QBO-id keyed, written only by
  `lib/qbo-sync.ts`; Xero writes neither). `lib/ar-aging.ts` reads **both**: a
  raw-SQL query over `transaction_links` for native invoices, keyed on
  `journal_entry_id` and date-filtered on the settling entry's `entry_date`,
  and `payment_applications` for provider-mirrored ones, discriminated by
  `isNative`. **A grep for the Drizzle symbol `transactionLinks` in
  `ar-aging.ts` returns nothing — the query is raw SQL. Don't conclude from
  that grep that the native path is missing.** `linksForAny` bridges the same
  split for the Linked Transactions panel.
  **The two graphs key on DIFFERENT ids for the same invoice** — this is the
  real obstacle, not the table count: `payment_applications.invoice_id` is an
  `invoices.id`, while `transaction_links.to_id` is a **`journal_entries.id`**.
  Join them through `invoices.journal_entry_id`. Open balance also
  has two answers: GL truth (`lib/accounting/payments.ts`) vs
  `invoices.qboBalance ?? total − paid`. Collapsing these onto
  `transaction_links` with `payment_applications` as a compatibility view is
  the next planned step.
- **A VIEW has no primary key — so `GROUP BY view.id` FAILS.** Postgres only
  treats other selected columns as functionally dependent on a grouped column
  when that column is a real primary key. On `customers`/`ap_suppliers` it
  isn't, so `GROUP BY apSuppliers.id` while selecting org_id/name/email/… dies
  with `column "s.org_id" must appear in the GROUP BY clause` — a **500 on the
  page**, invisible to `tsc` and to every no-database unit test. This is exactly
  how Payables → Suppliers broke. **Aggregate in a subquery and join it**, don't
  list every column in the GROUP BY: the list version works until someone adds a
  column to the select and forgets, and then it is a 500 again.
  `tests/architecture.test.ts` guards the pattern (proven to fail on a real
  violation, not merely to pass).
- **`customers` and `ap_suppliers` are compatibility VIEWS, not real tables**
  (migration `0079_unify_parties.sql`, 2026-09-06): both party types now
  live in one physical `parties` table (`party_type` discriminator), because
  Accounting's Customer/Supplier screens had drifted into a third, thinner
  copy of the same concept — see the module-IA note above. INSTEAD OF
  triggers on each view forward INSERT/UPDATE/DELETE/`.returning()` into
  `parties`, so every existing query against `customers`/`ap_suppliers` is
  unaffected — **except** a *new* foreign key can no longer target
  `customers.id`/`ap_suppliers.id` (Postgres can't FK to a view); target
  `parties.id` instead. `customers_legacy`/`ap_suppliers_legacy` hold the
  pre-migration data as an audit trail, not yet dropped. `ON CONFLICT` also
  doesn't work through a trigger-backed view — `lib/sage-sync.ts`'s one
  `onConflictDoNothing()` against `customers` was switched to plain
  check-then-insert; if you add a new sync/importer, insert into `customers`/
  `ap_suppliers` the same plain way, not with `onConflictDoUpdate/DoNothing`.

## A date is a date — never `new Date()` on a date-only value (2026-09-17)

Reported by ACC: QuickBooks showed an invoice due **15 Sep 2026**, our app
showed **14 Sep 2026**. Their standard, and now ours: *"If it is because of the
timezone difference — this should not happen. Date is the date."*

The data was never wrong. `invoices.due_date` is a `varchar(16)` holding the
literal `"2026-09-15"`, copied verbatim from QBO's `DueDate` by
`lib/qbo-sync.ts` — no Date object touches the write path. The bug was entirely
in rendering: **`new Date("2026-09-15")` is parsed by ECMAScript as UTC
midnight**, and every formatter then read it back with LOCAL getters. Anywhere
west of Greenwich that is the previous day, so for a US client *every* date-only
field in the app read one day early. It never reproduced for us because Vercel
and our own machines run east of or on UTC.

- **`lib/format.ts` is the single rule.** `dateParts()` detects a date-only
  shape and reads the YYYY-MM-DD components **literally, never building a
  Date**. `formatDate` / `formatDateShort` / `formatDateLong` / `formatDateUS` /
  `formatDateUSLong` / `fmt.date` / `fmt.shortDate` all go through it. Use them;
  do not hand-roll `.toLocaleDateString()` on a due/invoice/txn/promise date —
  that is exactly how it drifted into a dozen components.
- **`+ "T00:00:00Z"` is NOT the fix, it is the same bug.** It names the identical
  instant and still renders locally. Three components carried it and were wrong
  in precisely the same way. (`+ "T00:00:00"`, no `Z`, *is* local midnight and
  happens to be correct — but nobody should have to work out which of the two
  they wrote, so both are gone.) `tests/architecture.test.ts` guards the `Z`
  form, and that guard found six offenders the manual sweep had missed.
- **The detector is deliberately NARROW**: a bare `YYYY-MM-DD`, or one with an
  explicit **midnight** time (a `date` column serialises through JSON as
  `"2026-09-15T00:00:00.000Z"`, which is still a calendar date). A timestamp
  with a real time — `created_at`, `sent_at` — stays on the Date path, because
  `2026-09-16T02:00:00Z` genuinely *is* the evening of the 15th in New York.
  Widening it would introduce a new off-by-one in the opposite direction.
- **Server-rendered surfaces were latent, not safe.** `lib/statement-pdf.ts` and
  `lib/approval-pdf.ts` had the same pattern and only looked right because the
  process runs in UTC. These are documents a debtor or approver receives — the
  worst place for a date to be a day out — so they no longer depend on where
  they run.
- `mobile/src/format.ts` already had this right (it pins both parse and render
  to UTC). The web app did not. If you add a date renderer anywhere, match the
  mobile helper's intent or import the web one; don't invent a third rule.
- `tests/date-display.test.ts` asserts every formatter across seven timezones
  spanning UTC−8 to UTC+14 (including a half-hour offset and DST boundaries).
  It was **proven to fail on the old implementation** with the exact reported
  symptom, `expected '14 Sep 2026' to be '15 Sep 2026'` — not merely to pass.

## A deleted invoice is not receivable — every AR total filters `deleted_at` (2026-11-03)

Found from EDC's MCP report. When QuickBooks/Xero deletes an invoice, `lib/qbo-sync.ts`
soft-deletes it (`deleted_at`, stage Closed) but LEAVES its last open balance on the row.
The Board and `/api/invoices` filtered `deleted_at`; the AR snapshot (Dashboard), AR
aging, Executive Overview and reconcile did not, and aging deliberately ignores "Closed" —
so production carried ACC 152 deleted invoices / $93,981, EDC €13,902, EDC London £12 as
receivable (as at 2026-11-03: ACC $252,089 → $240,093, EDC €2,821,600 → €2,807,690).

- **Any new query that totals receivables must add `isNull(invoices.deletedAt)`.**
  `tests/ar-deleted-invoices.test.ts` checks every `.from(invoices)` in the listed AR
  surfaces (proven to fail with the filter removed) — add a new surface to its list.
- The deletion logic itself was checked and is sound (explicit change-feed deletions, or a
  full-sync absence sweep with caps), so excluding these never hides genuine debt.
- **Executive Overview never adds currencies** (`lib/ar-currency.ts`): AR/AP are totalled
  per currency; the headline is home, or — when everything open is in ONE other currency —
  that currency (`headlineTotal`), each figure carrying its own `currency`. Working capital
  adds only a home-currency headline. **ACC's org currency is EUR but all its invoices are
  USD** — likely a set-up error worth raising with them; the headline rule is what stops
  that reading as €0 owed. GL figures are `null` (`ledgerHeld: false`) when `isSyncedOrg`.
- **QBO sync log**: an incremental run's `qboTotalAR` was the balance of only that day's
  changed invoices (€0–€872k vs a €2.9m ledger). It is now the sum of mirrored
  `qbo_balance` on live invoices — the same quantity a full sync records.
- **`/api/qbo/verify`** counts only live, QBO-mirrored rows (natives were never in QBO);
  `?details=1` names the records behind each mismatch (EDC: 7 invoices / 3 payments
  still unexplained by counts alone). Not run against a live QBO yet.
- **Not bugs, reported as such**: €0.01 residuals and unapplied credit memos are real
  QuickBooks balances; "8850." and duplicate "8614" are numbers as typed in QuickBooks.

## QuickBooks webhooks store payments; a merge or delete is a soft delete (2026-11-04)

Found from EDC's questions about payments 72871/72873 and seven invoices "in the app but not in QuickBooks".

- **The webhook now writes the payment row.** `syncTargetedEntities` used to refresh only the invoices a
  payment settled; `payments`/`payment_applications` were written only by the full/incremental sync
  (STEP 7.6, nightly), so a morning payment was missing from the payments list all day.
  `persistWebhookPayments` upserts on the PARTIAL unique index `(org_id, qbo_id) WHERE qbo_id IS NOT NULL`
  (the conflict target must repeat that WHERE) and rewrites that payment's applications. It runs AFTER the
  block that reads the payment's previous applications to find de-linked invoices — rewriting them first
  would hide exactly those invoices. Fail-soft: logged, never fails the webhook; the nightly sync rewrites it.
- **One mapping**: `lib/qbo/payment-mapping.ts` (pure) is used by both STEP 7.6 and the webhook.
- **A QuickBooks Merge now soft-deletes the absorbed invoice** (`deleted_at`), like a Delete/Void. It used
  to set `payment_status = 'Written Off'`, as the delete path did before 0083, leaving the row live with its
  old balance — counted by the sync log's QuickBooks AR and `/api/qbo/verify`. Migration 0127 soft-deleted
  every live mirrored `Written Off` row (101: Aberny 93, EDC 7, EDC London 1; all already Closed). Nothing
  in the app writes `Written Off` now; `tests/qbo-payment-mapping.test.ts` pins that and the ordering above.

## Receivables are reported AS AT a date (2026-09-12)

**A receivable exists from the day it is invoiced.** An invoice dated after the
report date has not been issued yet, so it is not receivable then. Every AR
surface obeys this; `lib/format.ts`'s **`isWithinAsAt(invoiceDate, asAt)`** is
the single rule and the only place to change it.

- **Don't "fix" the filter back out.** `ar-snapshot`'s live path used to skip it
  on the argument that "a post-dated invoice is still owed" — while
  `computeArAging` filtered `invoiceDate <= asOf` for historical dates. Same
  report, two answers depending on the date picked. A client that raises
  invoices ahead of time to track a collection schedule saw $2.6m of
  not-yet-issued invoices reported as receivable, burying the $700 actually
  owed (Receivable Composition read 100% "not yet due"). The two paths now
  agree.
- **The real bug behind that old comment was timezone, not date logic.** `asOf`
  was UTC (`toISOString().slice(0,10)`), so near midnight it could sit a day
  behind the user's local date and drop genuinely-issued invoices. Use
  **`localToday()`**, never `today()`, for anything compared against an
  invoice/due date — `today()` is UTC and shifts the day either side of
  Greenwich. `matchesDueFilter` already carried this warning; it generalises.
- **`live=1` on `/api/reports/ar-snapshot`** means "this IS the caller's now" →
  use live provider balances instead of reconstructing a historical position.
  It exists because the client now sends a LOCAL date: comparing that to the
  server's UTC today would send every dashboard load west of Greenwich down the
  historical (QBO API) path. Callers omitting it behave as before.
- **A row with no invoice date is always in scope.** Absence of a date is not
  evidence a document is post-dated; excluding those under-counts real debt.
- **No "show future invoices" control on report surfaces — moving the As at
  date forward IS the affordance.** So the Dashboard's date input deliberately
  has **no `max`**, and `max={todayIso}` was removed from `/reports`' picker;
  re-adding it would leave an org that post-dates invoices no way to see them.
- **The Collections Board is the exception: a toggle, not a date picker.** It
  hides future-dated rows by default with "Show future-dated (N)". The board
  MUTATES state (drag to change stage, log a call), so acting on it while
  viewing a historical position would write today's changes against a past
  view. The cutoff is applied in ONE derived list that both the card and list
  views read — apply it in both places and they will drift.
- Fixing this at `ar-snapshot` fixes every Dashboard widget at once: they all
  read `effectiveInvoices` from that one snapshot, which is also what keeps the
  Dashboard reconciling with the Reports pages.

## Provider transactions into our own GL (in progress, 2026-09-13/14)

Goal, from the product owner: **no duplication — everything QBO has should live
in our model.** Master registers already do (`accounts`, `ap_items`,
`ap_tax_rates`, `ap_dimensions`, `employees` all carry `external_id`);
transactions were the one thing that got a parallel mirror instead. This closes
that.

**Status: SHADOW ONLY. Nothing is wired up.** `ingestOrgTransactions` is called
from `scripts/qbo-gl-ingest.ts` and nowhere else — not the sync, not a cron, not
the webhook handler. It writes `journal_entries`/`journal_lines` and no mirror
table, so a paying client is unaffected whether it runs or not. **A full sync
today still puts nothing in the GL, and the native Trial Balance is still empty
for a QBO org.**

- `lib/accounting/qbo-gl.ts` — PURE mapping, 12 posting entities, no db/network,
  so money-path logic is provable in tests. Two rules it enforces: never drop a
  line (every QBO txn is internally balanced, so a dropped line unbalances the
  entry, `postJournalEntry` rejects it, and the ledger silently gains a hole —
  unresolvable accounts go to Suspense instead); and refuse to plug an imbalance
  over 5c, because absorbing a real gap makes the books balance *and be wrong*.
- `QBO_NON_POSTING` names Estimate/PurchaseOrder/TimeActivity explicitly, and
  `mapQboTransaction` THROWS on an unknown entity. "Decided to skip" must stay
  distinguishable from "forgot" — that is the difference between a complete
  ledger and a quietly incomplete one.
- **Mirrored entries are REPLACED, not reversed.** The GL is immutable and
  reversal-only for entries *we* author; for a mirrored one QBO is the book of
  record. Five edits in QBO must not become eleven entries here. Guarded by the
  partial unique index on `(org_id, external_source, external_id)` (migration
  `0086`) — without it a webhook replay is not a duplicate row, it is a wrong
  trial balance.
- **Suspense (`1999`) is created ON DEMAND**, not seeded in `SYSTEM_ACCOUNTS`.
  `ensureSystemAccounts` is called from many paths, so listing it there made a
  new account appear in every org's Chart of Accounts — including a paying
  client's — from work meant to be invisible. Caught by verifying against a real
  database, not by reading the code.
- **The QBO mirror is HEADER-ONLY** — `invoices` has no line detail and no raw
  payload. A GL cannot be built by transforming what we already hold; every
  transaction must be re-read from QBO in full. That is the real scope here.

### Trial Balance: ours, never QuickBooks' (settled 2026-09-14)

**A Trial Balance (or P&L, or Balance Sheet) we show anyone comes from our own
`journal_lines`.** `lib/accounting/financials.ts` must stay computable with no
network at all — that is what makes it ours rather than a proxy.

- `lib/accounting/qbo-gl-verify.ts` calls QBO's `TrialBalance` report, and that
  is the ONLY sanctioned use: proving our ingested ledger matches their books,
  account by account, before anything reads from it. It is a test fixture
  reached from the CLI (`--verify`), never from the app.
- **`tests/architecture.test.ts` enforces this**, and the guard has been proven
  to fail on a real violation, not just to pass. It also pins the ingestion to
  the CLI. **When the ingestion is finally wired into the sync, that test is the
  thing to update — deliberately, in the same commit.**
- `/reporting/trial-balance` is a QBO passthrough and is currently the only TB a
  QBO org can see. Leave it until the native one reconciles, then retire it.
  Removing it first takes away a working report and gives nothing back.
- **Open decision: history cutoff.** Ingesting from a cutoff date needs an
  opening-balance journal at that date or the TB will not tie; that is not
  built. Ingesting all history avoids it. Recommendation on record: all history.

## Accounting data points — credit reasons, journal purpose, bill receipt, last edit (2026-10-28)

Audit of the native ledger found it already records payment method, terms,
due dates, reconciliation, dimensions and FX. Four gaps closed (migration
`0116`, `journal_entries`, additive only; rules in
`lib/accounting/entry-reasons.ts`, 13 tests):

- **`reason_code`** — fixed codes, never free text. `CREDIT_REASONS` for
  CreditNote / RefundReceipt / VendorCredit; `JOURNAL_REASONS` (accrual,
  prepayment, depreciation, reclass, correction, …) for Manual journals. The
  list is chosen by the document type, never by the caller.
  - **Required only where a PERSON creates the document**: `POST
    /api/documents/[type]` passes `requireReason: true` to `postDocument`, and
    `POST /api/ledger/journal` requires a purpose. System callers that reach
    `postDocument` directly — recurring templates, receipt/shipment matching —
    are NOT forced, or a recurring credit-note template made before 0116 would
    start failing. Edits never force it (a pre-0116 credit must stay
    correctable); a given code is still validated.
- **`received_date`** on Bill / Expense / VendorCredit — when the supplier's
  document arrived. Not before the document's date, not in the future (the
  server allows UTC-today + 1 so a user west of Greenwich is never refused).
  Gives bill capture lag.
- **`updated_at` / `updated_by`** — stamped by `updateDocument` on every
  in-place edit. `audit_events` already logged edits; this makes "edited after
  posting" queryable on the entry itself.
- Report: **Credits & Adjustments** (`/accounting/reports/credits-adjustments`,
  `/api/accounting/adjustments`): credits by reason (and as % of sales),
  supplier credits by reason, journals by purpose, bill capture lag, edits
  after posting. Excludes mirrored QBO/Xero entries (`external_id` set).
  "Not recorded" shows in amber.

## Production data points — planned vs actual, delay, downtime, scrap reasons (2026-10-28)

Same audit as the delivery work below, for Manufacturing Orders and job work.
Migration `0115`, additive only. `lib/inventory/production-performance.ts`
(pure, 19 tests) is the rule set; `/accounting/reports/production-performance`
(`/api/production/performance`) is the report.

- **Planned vs actual**: MO = `scheduledDate → dueDate` vs `startedAt →
  completedAt` (both already existed); job work = `dispatchDate →
  expectedReturnDate` vs close date. `classifyOrderTiming` scores an order
  only when finished or open past due — same rule as OTIF lines.
- **The first due date is kept** (`manufacturing_orders.original_due_date` /
  `reschedule_count`, `job_work_orders.original_expected_return_date` /
  `return_revisions`), via `applyReschedule`, which wraps the PO line's
  `applyPromise`. An order that had a due date before 0115 treats it as the
  original, so its first move still counts. Setting a first date is not a move.
- **Reasons are fixed codes, never free text** — `DELAY_REASONS`,
  `DOWNTIME_REASONS` (each flagged planned/unplanned), `SCRAP_REASONS`; a note
  carries detail. Unrecorded reasons show as "Not recorded" in amber in the
  Pareto, so the gap is visible rather than hidden.
- **Required where it matters**: a completion run with a rejected quantity is
  refused without `rejectReason` (`completeMoRun` only — NOT preview, which
  runs while the user is still typing); closing a job work order with lost
  material is refused without `wastageReason`. Delay reasons are optional
  (set from the MO drawer's Schedule panel / job work "Dates…" drawer).
- **Actual hours per operation** are now stored on each run
  (`production_runs.operation_hours`, `[{operationId, name, hours}]`). Before,
  only labour/overhead COST was kept, which can't be read back as time once
  rates differ. Planned hours for a run = the operation's planned hours × the
  run's share of the order; efficiency = planned ÷ actual.
- **Downtime** is its own table (`production_downtime`): work centre and/or
  MO, start/end instants (end null = still down), reason. Logged from the
  report's Downtime tab ("Log downtime"); API `/api/production/downtime`.
  Records time only — nothing posts.
- Runs posted before 0115 have no hours or reject reason; they count toward
  yield but show as "Not recorded".

## Purchase-order workflow — stages, send to supplier, supplier portal (2026-10-30)

Approved from a five-artboard mockup. Rules are pure in `lib/accounting/po-workflow.ts`
(30 tests); the db halves are `po-workflow-server.ts` (stages, items view, close/reopen
line, reject/reopen) and `po-supplier-server.ts` (send, portal, proposals). Migration `0117`.

- **One Stage column, the richest true state**: Rejected > Revision proposed > a manual
  stage > fulfilment (Late / Partly received / Received) > Confirmed > Sent > Created.
  Fulfilment is DERIVED from receipts and never configured; the rest are commitments.
  **Colour is for exceptions only** (Revision proposed, Rejected, Late, On hold), the
  Collections Board's rule, drawn by `components/po-stage-chip.tsx` from `lib/stages.ts`.
- **System stages are code, not rows**; `po_stages` holds only the org's own stages and
  label renames. Keys are immutable. A user cannot hand-pick an action-driven stage
  (`isManuallySettable`) — Created/Sent/Confirmed/Rejected/Revision proposed each have
  their own action. Sales Orders show their customer-commitment status (Created / Sent /
  Confirmed) on the same chip, NOT a derived fulfilment stage; only POs get send, reject,
  manual stages and the derived Late / Partly received / Received. Every line closed with
  nothing received reads **Cancelled**, never Received. A rejected PO leaves Receiving.
- **Send** (`POST /api/trade-documents/purchase-orders/send`) emails from the user's own
  mailbox: PO PDF attached + a private portal button per PO, several POs for one supplier
  in one email, `{ref}` resolved server-side (the Send Invoices rule). Sending stamps
  `sent_at`. One live `supplier_portal_tokens` row per PO — a resend keeps the link and
  extends its 30 days.
- **Supplier portal** (`/supplier-portal/[token]`, public, listed in `middleware.ts` and
  the module-gating allowlist) shows ONE PO and nothing else of the org. Confirm and
  Decline apply at once (decline is reopenable); **a revision is only stored**
  (`po_supplier_responses` + `po_line_revisions`) and the PO reads "Revision proposed"
  until a user decides. The supplier changes quantity and date, never price. Rate-limited
  per IP and per token; a newer proposal supersedes an unanswered one.
- **Accepting** re-prices the line at the same rate (`repriceLine`), recomputes the
  header, moves the PO to Confirmed, keeps `original_qty/original_date` on the revision
  row and counts a date move through `applyPromise`. Refused if the line already received
  more, or was billed beyond, the proposed amount.
- **Stop expecting an item** now takes a fixed reason code (`CLOSE_REASONS`) and is
  reversible (`DELETE .../po-lines/[id]/close`). Receiving and the PO list share ONE
  drawer, `components/po-workflow-drawers.tsx`.
- **Not built**: editing a PO after confirmation does not drop it back to Sent (there is
  no PO edit path yet); search does not match item names; "Sent" is stamped only by this
  email, not by a manual email elsewhere; the buyer is told of a supplier answer by email
  to the PO's creator only, not the alert bell.
- **Not verified in a browser**: the dev server could not reach Neon from the sandbox (TLS),
  so the list, drawers and portal were typechecked and unit-tested but not clicked through.

## Delivery data points — confirmation, promised dates, OTIF (2026-10-28)

Asked for directly: "real data points are missing... Statuses missing... if
someone created the PO - someone has to confirm the status and put the
expected time of delivery... I want to ensure that we have right data points in
place so we can produce world class reporting." Migration `0114`, all
additive (nullable or defaulted — no existing row changes meaning).

- **Three dates per PO/SO line, kept apart on purpose** (`trade_document_lines`):
  `requested_date` (what we / the customer asked for), `promised_date` (what the
  counterparty committed to — may move), `original_promised_date` (the FIRST
  promise, never overwritten) + `promise_revisions` (how many times it moved).
  **"On time" against the current promise alone is gameable** — a supplier who
  re-dates every order the day before it is due would score 100% — so Delivery
  Performance shows "vs first promise" beside "on time". `applyPromise` owns
  that rule (re-saving the same date is not a revision; clearing keeps history).
- **Lead time: supplier SKU link first, supplier register default second**
  (`resolveLeadTimeDays`) — SAP's order (info-record planned delivery time
  before the vendor default). `item_supplier_skus.lead_time_days` already
  existed; `parties.lead_time_days` is new, edited in `PartyDrawer` (suppliers
  only). **It is on `parties`, NOT the `ap_suppliers` view** — the view was not
  recreated, so read/write it on `parties` directly, as the parties routes do.
- **`requested_date` is stamped at PO/SO creation** (`createTradeDoc` →
  `requestedDatesFor`): an explicit header delivery date wins; otherwise a PO
  line gets order date + resolved lead time; nothing is invented when neither
  exists. Estimates get none — a quote commits to no delivery.
- **Confirmation** (`trade_documents.party_ref/sent_at/confirmed_at/confirmed_by/
  promised_date`): `party_ref` is the supplier's confirmation no. on a PO and
  the customer's own PO no. on an SO. Recorded via `confirmTradeDoc` / `PATCH
  /api/trade-documents/[kind]/[id]/confirm` from a Confirm drawer on the PO/SO
  lists, which also gained a status column (Unconfirmed / Sent / Confirmed).
  Any company user may record it — it moves no quantity or money, same as
  receiving. Validated in full before any write (no transactions).
- **The watchdog now measures PO lateness against the promise**
  (`coalesce(promised_date, expiry_date)` in `supplyChainWatchdog`) — a
  re-promised PO is not "late" until the new date passes; the slip is still
  visible in Delivery Performance.
- **Receipt / shipment paperwork**: `goods_receipts.delivery_note_no` (the
  supplier's delivery note / ASN — captured on the staged-receipt banner),
  `sales_shipments.carrier/tracking_no` (both ship forms) and
  `delivered_date` (proof of delivery — inline date cell on the shipments list,
  `PATCH /api/inventory/shipping/[id]`, refused before the ship date).
- **Report**: `/accounting/reports/delivery-performance` (`?side=customer` for
  customers) — OTIF, on time, vs first promise, in full, avg days late, actual
  lead time, overdue, re-promised and unconfirmed-order counts per party, plus
  an exceptions-first line list. API `GET /api/inventory/delivery-performance`;
  pure rules in `lib/inventory/delivery-performance.ts`
  (`tests/delivery-performance.test.ts`). A line scores only once complete
  (fully delivered, or closed short — closed short is never "in full") or once
  overdue. Lines without a stocked item are excluded.
- **Also fixed in the same pass**: `receiving-console.tsx` (the 2026-10-27/28
  iOS-style drawer commits already on main) violated two
  `tests/architecture.test.ts` guards — off-scale text sizes (14px/16px) and
  radii above the 8px ceiling (rounded-xl/2xl). CI on main was red; mapped to
  13px/15px and rounded-lg.
- **Not done, deliberately**: no line-level date entry on the New Document form
  itself (the Confirm drawer is the one place promises are set — a second entry
  point would need the same revision rule); no supplier e-mail/portal for the
  supplier to confirm themselves; "sent" is not stamped automatically when a PO
  is e-mailed (the Email/Send modal could call the confirm route with
  `markSent: true` — small follow-up).

## Deleting a receipt-matched Bill never un-billed the GRN — permanently stuck (2026-10-26)

Reported directly: "I am not able to delete the receipt of the item... 'this
receipt has been billed - reverse the bill first' However, I have already
deleted the bill." The stale wording ("reverse") was the smaller problem —
the real one is that `deleteDocument` never reverted `goods_receipts
.billedAmount`/`goods_receipt_lines.billedQty` for a Bill created via
`billFromReceipts`/`editBillFromReceipts`, so deleting the ONLY bill against a
receipt left it reading "billed" forever, with `voidGoodsReceipt`'s own guard
(`billedAmount > 0.005`) now permanently un-passable since the bill that
would need deleting is already gone.

- **Root cause**: `deleteDocument` deletes every `transactionLinks` row tied
  to the entry (line ~1348, `or(contextEntryId=entryId, fromId=entryId,
  toId=entryId)`) WITHOUT first reading the `receipt_bill`/`po_bill` links to
  revert what they represent — unlike `editBillFromReceipts` (built the day
  before), which carefully reverts-then-reapplies per line. Full deletion
  was the one path that never got this treatment at all; this bug predates
  yesterday's matching-table work (it's existed since `billFromReceipts`
  itself) but was only now hit in practice.
- **Fixed in `deleteDocument`**: for a Bill entry, BEFORE the links are
  deleted, every `receipt_bill` link is read and reverted — `goods_receipt
  _lines.billedQty` (and `trade_document_lines.billedQty` if PO-linked) by
  the link's own `qty`, `goods_receipts.billedAmount` by its `amount` —
  using `greatest(0, … - delta)` so a concurrent edit can never drive a
  counter negative. `po_bill` links are reverted too (same function, same
  bug applies to a Bill staged from a Purchase Order's lines): since that
  link carries only one aggregate total per PO (no per-line breakdown), the
  per-line amounts are re-read from the Bill's own `sourcePayload.lines`
  (`poLineId`+`amount`) — the exact source `closePoLinesOnBill` read when it
  first advanced them, so this is reverting from the same record, not
  reconstructing a guess — and each affected PO's status is recomputed
  (`Closed`/`Partial`/`Open`) from the refreshed totals.
- **Every other stale "reverse the ___ first" message yesterday's Reverse-
  removal sweep missed** — it only touched `lib/accounting/documents.ts`;
  `lib/inventory/void.ts` (voidGoodsReceipt/voidShipment/voidProductionRun/
  voidJobWorkOrder/voidStockAdjustment) and `lib/inventory/valuation.ts`'s
  `reverseInventoryByEntry` — the function whose own thrown message is what
  actually surfaces through `err(e?.message || fallback)` in every caller,
  making the void.ts fallback text dead code in practice — had eight more,
  all reworded to "delete"/"undo" to match reality.
- **A SYMMETRIC gap confirmed, NOT fixed in this pass**: `invoiceFromShipments`
  (the sales-side mirror of `billFromReceipts`) has the identical shape —
  one `shipment_invoice` link per shipment with `amount` hardcoded to `0`
  and no `fromLineId`/`qty` at all — so deleting an Invoice created from a
  Shipment will leave `sales_shipments.invoicedAmount`/`shipment_lines
  .invoicedQty` stuck exactly the same way, with `voidShipment`'s own guard
  then permanently un-passable. Fixing it properly needs the same per-line
  `transactionLinks` rework `billFromReceipts` got yesterday (fromLineId +
  qty), which wasn't done for shipments. Flagged here rather than guessed
  at with an incomplete partial fix — the next person to hit "this shipment
  has been invoiced" after deleting the invoice should start here, not
  rediscover this from scratch.
- **`scripts/_fix_orphaned_grn_billed_amounts.ts`** (dry-run by default,
  `--commit` to apply) finds every `goods_receipts` row with `billedAmount >
  0` and NO surviving `receipt_bill` link, and clears its billed counters —
  a one-time repair for any receipt already stuck by this bug before the
  fix shipped. Confirmed it correctly leaves a receipt alone when its link
  is still live (found one genuinely still-billed receipt plus one
  genuinely orphaned one on a test run) — not run against production, since
  the specific stuck receipt reported here lives in whichever database the
  reporter's own session points at, not the `vercel-dev` branch this
  session has credentials for.
- tsc clean, 694/694 tests pass.

## A Bill-from-receipt gets a real matching table, and can be edited in place (2026-10-25)

Direct feedback on a "View bill" screenshot of a Bill created via `billFromReceipts`
(see "'Add to Bill' reworked" above): "I am not comfortable with the Bill
created against GRNs... On the Bill user would only see - Items in the Memo -
which is weird... The interesting part is Entry behind this form is correct.
But the way this form has been visualized is not acceptable... At the end of
the day user would be interested to see What was the PO QTY, What was
received & What was billed... this is a very classic case in the accounting
world." Scoped carefully before building (three rounds of confirmation) given
the GRN/Bill period-independence question this raised.

- **Root cause, confirmed by reading the code, not guessed**: `billFromReceipts`
  has always posted each receipt line as a plain Account line (`itemId: null`,
  `accountId` = the item's GRNI/GR-IR clearing role) — correct for the ledger,
  but on reopening, the Accounts-tab account picker (`lineAccounts` in
  `new-document-form.tsx`) only lists Expense-classified accounts for a
  purchase document, so GR/IR (a liability) was never in the list and the
  select rendered blank. The Accounts table also has no Qty/Rate columns at
  all. The only place a decent matching table DID exist —
  `new-document-form.tsx`'s "Goods receipts on this bill" block — was pure
  client state shown only while staging, before Save; it was discarded the
  moment the document was saved and reopened. A second, smaller gap bundled
  into the same fix: `billFromReceipts` hardcoded the `receipt_bill` link's
  `amount` to `0`, so the Related Transactions panel always showed 0.00.
- **The GRN/Bill period-safety question, resolved by the architecture itself,
  not by adding new checks**: a Goods Receipt and the Bill billing it are
  TWO SEPARATE journal entries, each dated and period-locked independently —
  that is the entire reason a GR/IR clearing account exists (to bridge
  receipt and invoice landing in different periods without either restating
  the other). Editing a Bill's qty/price only ever touches the Bill's OWN
  entry (gated on the Bill's own `bookCloseDate` check, exactly like every
  other edit) and the receipt line's running "billed so far" counters, which
  are bookkeeping metadata, not a dated posting — so a closed GRN period has
  no bearing on editing a later Bill against it.
- **`transaction_links` gained a `qty` column** (migration `0113`, nullable,
  used only by `receipt_bill`) — `journal_lines` has no quantity column at
  all (the GL is pure debit/credit), so this is the one place a Bill-from-
  receipt's per-line billed qty survives for display and for editing.
  `billFromReceipts` now creates ONE link PER RECEIPT LINE (not per receipt),
  each carrying `fromLineId` (the `goods_receipt_lines.id`), `toLineId` (the
  exact `journal_lines.id` that line produced — recovered via `postedGrniRows`,
  which relies on the proven invariant that `buildSalesPurchaseLines`' Bill
  branch preserves `input.lines` order for every debit line and appends tax/
  control lines strictly afterward), `qty`, and the REAL `amount` (fixing the
  0.00 bug as a side effect). `lib/accounting/links.ts`'s `linksFor()` now
  collapses rows sharing `(direction, other document, relation)` into one,
  summing amounts — every other relation only ever produced one row per pair
  anyway, so this is a no-op for them; it's what turns N per-line
  `receipt_bill` rows back into one sane "Related transactions" row.
- **The matching table** (Item · PO Qty · Received · Billed so far (every
  bill) · This bill's Qty · Rate · Amount) is now the SAME component used
  both while staging (enhanced with the PO Qty/Billed-so-far columns it
  didn't have before) and when reopening an already-posted receipt-matched
  Bill — `GET /api/inventory/receiving/bill?billEntryId=X` (new mode on the
  existing route) joins the per-line links back to `goods_receipt_lines`/
  `trade_document_lines`/`goods_receipts`. It replaces the generic Items/
  Accounts editor entirely for such a Bill (gated in `new-document-form.tsx`
  on `postedReceiptMatch.length > 0`, the same pattern `stagedReceipts.length`
  already uses for the pre-save case) — a "View journal entry" toggle reveals
  the underlying Dr/Cr rows read-only for anyone auditing, built from the
  already-loaded `lines` state, so the actual GL entry is never hidden, only
  not the default view.
- **Editing is true in-place — same Bill id, same `BILL-` number** (QBO
  parity, deliberately unlike a Goods Receipt's own void-and-repost
  correction — a Bill already edits in place everywhere else in this app).
  New `editBillFromReceipts()` (`lib/inventory/receiving.ts`, parallel to
  `billFromReceipts`, not routed through the generic `updateDocument` line-
  item path directly — though it CALLS `updateDocument` as its "replace lines
  in place" engine, since inventory never moves again at bill-edit time, only
  at receipt time, so `updateDocument`'s unconditional
  `reverseInventoryByEntry`/`planDocumentInventory` calls are safely no-ops
  here). A line NOT named in the edit request is reproduced BYTE-IDENTICAL
  from the Bill's own stored `sourcePayload.lines` (which IS the exact
  `billLines` array from creation, pre-tax/pre-control-line) — this is also
  how an unedited line's own already-applied price-variance (P-03) survives
  an edit to a DIFFERENT line on the same Bill, with no separate record of
  "what price was used" needed: the original posted line already is that
  record. `updateDocument` gained an optional `opts?: {revaluations}` param
  (mirroring `postDocument`'s own, previously edit-only-missing) so a price
  correction on edit gets the exact same lot-revaluation treatment as on
  create. Every existing `receipt_bill` link for the Bill is deleted and
  recreated after each edit (not just the edited lines') because
  `updateDocument`'s delete+reinsert of `journal_lines` invalidates every
  `toLineId`, not only the changed ones'.
- **Scope held deliberately narrow, per explicit confirmation**: only
  quantity and invoice price are editable per line; which receipts/lines are
  ON a Bill can't change via this path (add/remove is a delete-and-recreate
  case, consistent with every other structural document change in this app).
  `hasSettlementLink` (now exported from `documents.ts`) gates this exactly
  like every other Bill edit — a receipt-matched Bill with a payment or
  credit applied can't be corrected here until that's removed first.
- Migration verified clean against the dev branch (`npm run db:verify`) —
  the new column introduces zero drift; the 2 pre-existing failures and 32
  warnings are the same unrelated, already-documented legacy drift this file
  describes elsewhere. tsc clean, 694/694 tests pass.

## Reverse removed everywhere — Edit/Delete only, gated on real settlement (2026-10-25)

Prompted directly, with screenshots of a "View bill" header and a blank "New
bill" form: "Remove the reverse function fully... When someone opens the
saved forms in QBO they open up in the editable window. Right now it is
not... The right-hand suggestions window should be collapsable... Amount
fields are not aligned... for the buttons we should only use the bottom
line... this needs to be done across all the forms." Clarified before
building: "Remove Reverse Everywhere. Allow delete instead only if nothing is
linked [to] a prior doc. Bill should not be deleted if the payment is linked
with the bill. But it can be deleted if only linked with prior docs in the
chain, like GRN."

- **The user-facing Reverse feature is gone, not just hidden.**
  `app/api/ledger/journal/[id]/reverse/route.ts` (the HTTP endpoint) is
  deleted outright. `lib/ledger.ts`'s `reverseJournalEntry` and
  `lib/accounting/documents.ts`'s `onEntryReversed` are **kept** — they're
  the internal mechanism `lib/accounting/period-close.ts` still uses to
  reopen a closed period (its own system-generated Closing entry is reversed,
  never user-facing). Removing those would have broken period reopening for
  an unrelated reason.
- **Edit/Delete are now gated on SETTLEMENT, not on any link at all.**
  `updateDocument`'s line-item branch used to refuse editing if the document
  had *any* row in `transactionLinks` — which blocked editing a Bill that
  merely came from a Goods Receipt, with no payment anywhere near it. The new
  `hasSettlementLink(orgId, entryId)` (in `lib/accounting/documents.ts`,
  immediately above `updateDocument`) checks only for a `payment`/`credit`
  relation — exactly the two `deleteDocument` already distinguished in its
  own inbound/outUsed checks. `updateDocument` and `deleteDocument` now share
  this one rule instead of `updateDocument` using a stricter one than
  `deleteDocument`; `app/(app)/accounting/transactions/[id]/page.tsx` mirrors
  the identical check client-side (`hasSettlementLink` there, computed from
  `data.links`) so the button the user sees and the server's own refusal
  never disagree. A provenance link (`po_bill`, `receipt_bill`, `conversion`,
  …) is explicitly **not** a reason to block a correction — per the user's
  own rule, a Bill linked only to its GRN can still be deleted or edited; one
  with a Payment or Credit applied cannot, until that's removed first.
- **View and Edit are merged — QBO parity.** Opening a saved document used to
  always render read-only (`readOnly` was hardcoded true) with a separate
  "Edit" button that navigated to `/accounting/new/[type]?edit=...`. Now
  `transactions/[id]/page.tsx` passes `readOnly={!canEdit}` straight into the
  same `NewDocumentForm` instance — a document free to correct opens directly
  editable, no extra click; one that's been settled opens inert, same as
  before. The "Edit" button and its `Pencil` icon are gone entirely; there is
  no second entry point to reach an edit.
- **Every action lives in the bottom bar now — nothing but a status badge and
  Close in the header.** `NewDocumentForm` gained a `headerBadge?: ReactNode`
  prop (the status pill only) alongside the existing `actions?: ReactNode`
  prop (Download/Print/Email/Make-recurring/Delete), and the footer changed
  from `justify-end` to `justify-between`: a left-aligned group (the
  trade-document Download/Print/Email buttons, formerly self-rendered in the
  header, plus whatever `actions` the caller passed) and a right-aligned
  group (Cancel/Save, or Close when read-only) — exactly the user's "only use
  the bottom line" ask, applied once in the shared component so it covers
  every document type without a second place to miss.
- **The Add-to-Bill suggestions panel is collapsible, which also fixed the
  Amount-column misalignment** the user attributed to it. New
  `suggestionsCollapsed` state renders either the full `w-[320px]` panel
  (with a `ChevronRight` collapse toggle in its own header row) or a slim
  `w-10` strip with a vertical label to re-expand — the Items/Accounts table
  gets its full width back once collapsed, which was indeed squeezing the
  Amount column.
- **A second, independent Reverse surface was found and fixed in the same
  pass**: `app/(app)/settings/accounting/journal/page.tsx` (Settings →
  Accounting → General Ledger, the raw manual-journal-entry screen — a
  completely different page from the document forms above, with no Edit
  concept of its own) had its own `reverse()` function calling the same now-
  deleted route. A grep for the route path after deleting it is what caught
  this — it would otherwise have 404'd silently on click. Manual JEs have no
  delete button there either until now; fixed by wiring a `del()` function
  to the already-existing `DELETE /api/ledger/journal/[id]` route (which
  already calls `deleteDocument` and already enforces the same settlement
  rule) — one more caller of an endpoint that already existed, not new
  server logic. The page's copy ("Entries are immutable — corrections are
  posted as reversals") and its file-header comment were updated to match.
- **Every other stray "reverse it instead" error message in
  `lib/accounting/documents.ts` was reworded**, not just the two load-bearing
  checks — the doc comment above `updateDocument`, the payment-edit path's
  own two guards (unapplied credit used elsewhere; settlement amount ≤ 0),
  the inventory-already-consumed guard on both the edit and delete paths, and
  the "this transaction type can't be edited in place" guard for non-editable
  source types. None of these changed behavior — they were already correctly
  refusing the action — only the guidance text, which used to tell the user
  to do something (Reverse) that no longer exists.
- `tests/module-gating.test.ts`'s `API_OWNERS`/`UNOWNED_API` allowlist had
  `"/api/ledger/journal/abc/reverse"` as a "never gated" example path — now
  removed since the route is gone; the reverse-completeness check (which
  derives real routes from files on disk) needed no other change, since
  deleting the route file is what it actually watches for.
- 56 test files / 694 tests pass; `tsc --noEmit` is clean. Live browser
  verification of the UI changes was attempted but blocked by an unrelated
  dev-environment issue: the Next.js dev server process couldn't reach Neon
  (`neon fetch failed`, 100% of attempts) while a standalone `tsx` script in
  the same shell connected successfully every time — a sandboxed dev-server
  networking quirk, not a regression from this change. Verified instead by
  full reading of the diffs plus the automated test suite above.

## Correcting an already-posted GRN (2026-10-24)

Follow-up to the receiving two-GRN fix above: the user asked for a GRN to be
openable and correctable, "similar to the PO form," with the correction
adjusting the linked PO's quantity automatically — confirmed before building
that this would be implemented as void-and-repost, since this ledger has no
in-place edit anywhere (reversal-only, see "Accounting foundation" below).

- **`lib/inventory/receiving.ts`'s new `editGoodsReceipt(orgId, receiptId,
  input, actorId)`**: runs `preflightReceipt` (the same up-front, read-only
  checks `postGoodsReceipt` itself does — date format, lines present, items
  resolve and are tracked, currency/rate — deliberately duplicated rather
  than extracted into `postGoodsReceipt`'s body, so the create path stays
  untouched) BEFORE calling `voidGoodsReceipt`, so a mistake in the
  correction itself is caught before the original receipt is gone, not
  after. `voidGoodsReceipt`'s own guards apply unchanged: refused if the
  receipt has been billed, or if the received stock has since been
  consumed/sold on. On success, `postGoodsReceipt` posts the corrected
  lines as a fresh receipt (new `GRN-` number) — the PO's `receivedQty` is
  restored by the void and re-advanced by the repost, landing correct
  either way.
- **New `PATCH /api/inventory/receiving/[id]`** calls `editGoodsReceipt`.
  `GET /api/inventory/receiving/[id]` was extended to also join
  `inventory_lots` for `supplierBatchNo`/`productionDate`/`bestBeforeDate` —
  those GS1 fields live on the LOT, not `goods_receipt_lines` (which only
  has `lotNo`/`expiryDate`), so the edit form couldn't otherwise resume
  what was originally entered.
- **UI**: `components/receiving-console.tsx`'s new `EditReceiptDrawer` — a
  flat, `AdhocReceive`-styled multi-line editor (not the PO-drilldown's
  per-line `LotCapture`, which is built around an *open* PO line's
  remaining-quantity context that doesn't apply to an already-posted
  receipt) pre-filled from `GET .../[id]`. A PO-linked line's item is
  locked (changing which item a PO line received doesn't make sense without
  also changing which PO line it's linked to); qty, lot/batch, expiry, and
  the GS1 fields are all editable, and lines can be added or removed.
  Supplier is read-only — changing a receipt's supplier on a "correction"
  would re-attribute PO-linked lines to a PO they don't belong to; that's a
  void-and-re-receive-under-the-right-PO case, not an edit.
- **Entry point**: a Pencil icon per row on the Receiving list, next to the
  existing void (Trash) icon — shown live only when `billedAmount <= 0.005`
  (dimmed with a tooltip otherwise, matching the exact condition
  `voidGoodsReceipt` itself enforces, so the UI never offers an edit the
  server would refuse).
- **Not done**: editing a receipt whose lines were already partially billed
  is refused outright (reverse the bill first) — there's no partial-edit
  path that only touches the still-unbilled portion of a receipt. This
  matches how every other correction in this app already works (void,
  don't partially patch).

## QBO form-parity sweep — Phase 3: voucher print template for Transfer/Journal Entry (2026-10-25)

Closes the one gap Phase 1 deliberately deferred: Manual (Journal Entry) and
Transfer had Print/Download nowhere, because forcing them through the
invoice-shaped template (`components/print-document-sheet.tsx`) would have
produced a nonsensical document — no party to put in the party box, no
"goods and services" line items, no balance-due concept.

- **`lib/accounting/document-print.ts` gained a `VOUCHER_TYPES` branch**
  (`Manual`, `Transfer`) inside `loadLedgerDocumentForPrint`, returning early
  with a new `voucherLines: PrintVoucherLine[]` field (`account`, `name`,
  `description`, `debit`, `credit`) built straight from `journal_lines` —
  the EXACT same Account/Name/Description/Debit/Credit shape the on-screen
  generic ledger view (`transactions/[id]/page.tsx`'s non-form-view branch)
  already renders, so the printed copy and the on-screen view can never
  show different data for the same entry.
- **`PrintSheetBody` branches on the new `doc.isVoucher` flag**: the masthead
  and footer are shared with every other document type (same company
  header, same styling), but the middle of the page swaps the party-box +
  item-lines + balance-due block for a plain debit/credit table with a
  totals row — reusing the existing `.lines`/`.totwrap` CSS rather than a
  parallel stylesheet. `showBank` (our own bank details panel) is suppressed
  for a voucher too — a Transfer or Journal Entry has no counterparty to
  send money to.
- **`transactions/[id]/page.tsx`'s `canPrint`** now includes `Manual` and
  `Transfer` alongside the existing line-item/settlement/Deposit types —
  this is the last document type gap from the original Phase 1 audit.
- **Not extended to Email/Send** — these have no party, so "email this
  document" has nothing to send it to; `EMAILABLE` stays as scoped.
  Attachments and Audit history already worked for Manual/Transfer
  unconditionally (both were wired into the generic ledger view with no
  type restriction back in Phases 4/5), so nothing needed to change there.

This closes the full six-phase QBO form-parity sweep: Print/Download, Email/
Send, Attachments, Audit history, Make Recurring, and this voucher template —
every gap identified in the original audit is now built. tsc clean, 694/694
tests pass.

## QBO form-parity sweep — Phase 6: Make Recurring (2026-10-25)

The last of the six phases the client asked for, in order. A saved document
can now be turned into a template that auto-posts a fresh copy on a
schedule, the way QBO's own "Make recurring" works.

- **`recurring_templates`** (migration `0112`) stores a `payload` that is the
  SAME `PostDocInput` shape already stored in `journal_entries.sourcePayload`
  — built via `lib/accounting/documents.ts`'s existing `documentPayload()`
  (the same reconstruction logic the edit/reopen path already uses), minus
  `date`/`docNumber`/`dueDate`: a fresh run always sets its own date, gets a
  freshly allocated number, and (if the original had `termsDays` rather than
  a fixed `dueDate`) computes its own due date relative to the NEW date
  rather than repeating one fixed date forever. Generating an occurrence is
  therefore just `postDocument(orgId, {...payload, date}, createdBy)` —
  the one posting engine, not a second one.
- **Scoped to `RECURRABLE_TYPES`** (`lib/accounting/recurring.ts`, shared by
  both the client button and the API route so the two can never drift apart)
  — Invoice/SalesReceipt/CreditNote/RefundReceipt/Bill/Expense/VendorCredit,
  the same set `transactions/[id]/page.tsx` already calls `LINE_EDITABLE`.
  Payment/BillPayment/Deposit/Transfer/Manual Journal Entry are deliberately
  excluded — their "amount" varies occurrence to occurrence in a way that
  makes a templated copy misleading rather than useful. Trade documents
  (Estimate/PO/SO) aren't recurring in this phase either.
- **`inngest/functions/recurring.ts`'s two functions mirror `chase.ts`'s own
  shape exactly** — a cron scheduler (`06:00 UTC`, before the `08:00` chase
  run) fans out one event per org, a per-org handler processes it in
  isolation with each template wrapped in its own `step.run` (so a failed
  template doesn't block the rest of the org, and a retry doesn't
  regenerate an already-created occurrence). Gated on
  `requireActiveSubscription`, same as chase. Uses `today()` (UTC), not
  `localToday()` — this runs with no viewer, so there is no "local" to be
  relative to; matches `chase.ts`'s own precedent exactly.
- **Scheduling math is pure and tested** (`lib/accounting/recurring.ts`'s
  `nextOccurrence`/`isTemplateFinished`, `tests/recurring.test.ts`) — reuses
  `report-periods.ts`'s existing `addMonthsToDate`/`addDays` (the latter
  widened from file-private to exported) rather than a second date-math
  implementation. Covers the month-end clamp (Jan 31 + 1 month → Feb 28),
  a leap-day source date, and all three end conditions.
- **Auto-send reuses the Phase 2 Email/Send defaults, duplicated
  deliberately rather than an HTTP round-trip**: `sendRecurringEmail()`
  builds the same subject/body `components/document-email-modal.tsx` would,
  from the same `loadLedgerDocumentForPrint` data, then renders the PDF via
  the same `renderLedgerDocumentPdf` Download/Email already use — because
  this runs server-side already, inside a background job with no browser,
  so calling the HTTP API route would just be routing through itself.
- **`components/make-recurring-modal.tsx`** turns an EXISTING saved document
  into a template (there is no "make recurring" option on a brand-new,
  unsaved document in this phase — QBO offers that too, but it's a
  materially different integration point into the create flow, deliberately
  deferred). **`/accounting/recurring`** (new sidebar entry, Accounting →
  Setup) lists/pauses/resumes/deletes templates — it does not create one;
  that always starts from a document's own screen.
- **Not done in this phase**: no "Reminder" or "Unscheduled" template modes
  (QBO's other two besides "Scheduled", which is what this builds) — an
  always-active automatic schedule is the only kind; no custom email body
  per template (auto-send always uses the same default wording Email/Send
  does); editing a template's own future dates/amounts mid-schedule is
  pause-then-delete-then-recreate, not an in-place content edit (only name/
  frequency/interval/end-condition/auto-send/active are PATCH-able).

Migration applied and verified clean on the dev branch (110/112 applied, 153
tables, 2131 columns checked, no new warnings). tsc clean, 694/694 tests pass.

## QBO form-parity sweep — Phase 5: Audit history per document (2026-10-25)

Client picked this as the next phase. Reused existing infrastructure rather
than inventing a fourth logging mechanism: the app already had `audit_events`
— a generic "track & trace" log covering Receivables (`email_sent`,
`stage_changed`, `promise_to_pay`, …) and Payables (`bill_approved`,
`purchase_order_submitted`, …) workflow events, keyed on `customerId`/
`projectId`/`invoiceId`, written by `lib/audit.ts`'s `logEvent()`.

- **`audit_events` gained the same `(docType, docId)` discriminator** Print/
  Download, Email/Send and Attachments already use (migration `0111`,
  nullable columns + an index) — NOT a new table. One log now serves both
  its original purpose (Receivables/Payables workflow, via customerId/
  projectId/invoiceId) and per-document history for every type, including
  ones with no invoiceId at all (a Bill, a Payment, a Journal Entry).
  `document_emailed` is deliberately its own event type, separate from the
  existing `email_sent`/`email_manual` (the Receivables chase-email
  timeline, keyed on invoiceId) — conflating the two would have mixed an
  AR-specific timeline with a generic one keyed completely differently.
- **Seven new event types**: `document_created`/`edited`/`reversed`/
  `deleted`, `document_emailed`, `attachment_added`/`removed`. Logged at the
  SAME single choke points this whole sweep has built on: `lib/accounting/
  documents.ts`'s `postDocument`/`updateDocument`/`deleteDocument` (native),
  `lib/accounting/trade-documents.ts`'s `createTradeDoc`/`deleteTradeDoc`
  (trade — `deleteTradeDoc` gained an `actorId` param it didn't have before,
  its one caller updated in the same change), the reverse route (`/api/
  ledger/journal/[id]/reverse`), `/api/email/send`'s new `attachDocument`
  branch, and both Attachment routes. Every `logEvent()` call is fire-and-
  forget with its own `.catch` — this history must never be able to break
  the action it's describing, the same rule `lib/audit.ts`'s own doc comment
  already states.
- **Actor name is resolved fresh at READ time, not trusted from the write.**
  `documents.ts`'s create/edit/delete/reverse calls only ever have an
  `actorId` (a bare user id), not a full session with a name — rather than
  plumb a name lookup into every one of those call sites, `GET /api/
  documents/audit` joins `users` once and resolves it there, so every row
  shows a correct, current name regardless of which write path logged it.
  Attachment/Email events, which DO have a session in scope at the route
  level, still pass `actorName` too — redundant with the join, but harmless,
  and consistent with how the pre-existing Receivables/Payables event types
  already populate it.
- **A deleted document's own history is intentionally still readable.**
  `deleteDocument` logs `document_deleted` using the entry's data captured
  BEFORE the row is removed — but the row is genuinely gone afterward, so
  `docBelongsToOrg` (the same ownership check Attachments introduced) would
  otherwise 404 the whole audit list. `GET /api/documents/audit` falls back
  to "does at least one event exist for this org+doc?" when ownership fails,
  so the one event that explains why the document can no longer be opened is
  never the one thing you can't see. In practice this matters less for the
  per-document panel (nothing is left to open once deleted) than for the
  existing `/admin` audit-event export, which this change feeds unchanged.
- **`components/document-audit-panel.tsx`** is self-contained, the same
  `{kind, id}` shape as every other panel in this sweep — wired into the
  same two places, unconditionally like Attachments (not scoped like
  Email/Send's `EMAILABLE` set — history matters for every document type).
- **Not done in this phase**: no field-level diff ("Amount changed from X to
  Y") on `document_edited` — it records only that an edit happened, not
  what changed; QBO's own audit log does show field diffs, and building
  that would mean capturing a before/after snapshot per edit, a materially
  bigger change than reusing the existing log. No read-access logging
  (opening/viewing a document is not an event here, matching QBO itself,
  which also doesn't log views).

## QBO form-parity sweep — Phase 4: file Attachments per document (2026-10-25)

Client picked this as the next phase. New data model, unlike Phases 1–2
(Print/Download, Email/Send), which only ever reused what already existed —
genuinely new storage and a new table, scoped tightly to stay "build once."

- **`document_attachments`** (migration `0110`) is polymorphic on
  `(docType, docId)` — the SAME "ledger" | "trade" discriminator and id space
  Print/Download and Email/Send already use (`journal_entries.id` or
  `trade_documents.id`), not a third one. No FK on `docId`, same tradeoff
  `transaction_links.fromId/toId` already accepts, for the same reason (the
  id is polymorphic across two different tables).
- **Upload goes straight from the browser to Vercel Blob**
  (`app/api/documents/attachments/blob-token/route.ts`, mirroring the
  existing `/api/batch/upload/blob-token` pattern verbatim) — never through
  one of our own serverless functions, which cap request bodies at ~4.5 MB
  with no app-level override, and a scanned receipt or multi-page PDF can
  easily exceed that.
- **`blobUrl` is never returned to the client** — `GET /api/documents/
  attachments` (the list) only ever returns id/filename/contentType/
  sizeBytes/createdAt/uploadedBy; a download goes through `GET /api/
  documents/attachments/[id]`, which re-checks org ownership and proxies the
  file server-side. Vercel Blob URLs are public-by-default (the random
  suffix is obscurity, not access control) — these can be scanned receipts
  or signed POs, as sensitive as the ledger entry they're attached to, so
  access control lives in our own layer, not the storage provider's.
- **The row is created by the client's own follow-up call, not Vercel's
  `onUploadCompleted` webhook** — that webhook is a server-to-server call
  from Vercel's infrastructure that doesn't fire reliably on localhost (the
  batch-upload route's own comment already states this and deliberately does
  nothing in it); depending on it here would mean an uploaded file with no
  record of it existing, some of the time, with no visible error. The client
  calls `POST /api/documents/attachments` itself immediately after the blob
  upload finishes, which is also where the one new access-control check
  lives: `lib/document-attachments.ts`'s `docBelongsToOrg` — called before
  issuing the upload token (refusing to let an org attach anything to a
  document it doesn't own) and again before the row is created, the same
  "one choke point" pattern `resolveLocationId`/`fetchQboInvoicePayInfo`
  already use for their own single-decision rules.
- **`components/document-attachments-panel.tsx`** is self-contained, the
  same shape as `DocumentEmailModal` before it — given only `{kind, id}` it
  lists/uploads/downloads/deletes everything itself. Wired into the SAME two
  places: `new-document-form.tsx` for trade documents (Estimate/PO/SO, which
  have no detail page of their own) and `transactions/[id]/page.tsx`'s
  `afterContent`/generic ledger view for every native document — deliberately
  **unconditional** there, unlike Email/Send's `EMAILABLE` scoping, because
  QBO itself lets you attach a file to any document type including Bills and
  Journal Entries; attaching is not a "this goes out to someone" action the
  way sending is.
- **Not done in this phase**: no activity-log entry records who attached or
  removed a file (Phase 5 — Audit history territory); no virus/malware
  scanning of uploaded content; no preview-in-browser for images/PDFs (a
  download is always a save-to-disk today).

## QBO form-parity sweep — Phase 2: Email/Send inline from the document form (2026-10-24)

Client chose this as the next piece after Phase 1 (Print/Download). Built as
a genuinely generic capability, not an Invoice-only one — reused everything
Phase 1 already built rather than inventing a parallel data path.

- **`components/document-email-modal.tsx`** (new) is self-contained: given
  only `{kind: "ledger"|"trade", id}`, it fetches the document's print-ready
  shape from the SAME `GET /api/print/document` endpoint the `/print/...`
  preview pages already use — which already resolves company name, party
  email, and the document's label/number — and prefills To/Subject/Body from
  it. No new data plumbing was needed for this: every field the modal shows
  was already computed by the Print/Download work.
- **`POST /api/email/send` gained an `attachDocument: {kind, id, filename?}`
  field.** The server renders the exact PDF `/api/print/pdf` would produce
  (same `lib/pdf/document-pdf.ts` functions) and attaches it directly —
  deliberately NOT routed through the existing `extraAttachments` (base64)
  field, which would mean the client fetching the PDF, base64-encoding it
  (~33% size bloat) and re-uploading it, for no benefit over rendering it
  once, server-side, where it was going to be rendered anyway.
  `export const runtime = "nodejs"` was added explicitly (headless Chromium
  cannot run on the Edge runtime — the same constraint `/api/print/pdf`
  already states) even though Node was already the implicit default.
- **Scope matches QBO's own action bar, not "every document type."**
  Invoice/Sales Receipt/Credit Note/Refund Receipt/Payment/Bill Payment (to a
  Customer) and Estimate/Purchase Order/Sales Order (to a Customer or
  Supplier) can be emailed. **Bill/Expense/Supplier Credit deliberately
  cannot** — those are purchase documents received FROM a supplier, not sent
  to one; QBO's own action bar has no "Send" on a Bill either, and adding one
  here would imply a workflow (negotiating a bill by email from inside the
  app) nobody asked for.
- **Wired into two places, not a shared page**, because trade documents and
  native ledger documents are opened differently: `components/new-document-
  form.tsx` carries its own Email button (self-contained, reading its own
  `editId`/`cfg.trade` state) for Estimate/PO/SO, which have no detail page
  of their own — the SAME reasoning the Phase 1 Print/Download buttons there
  already followed. `app/(app)/accounting/transactions/[id]/page.tsx` carries
  the native-document Email button in its shared `actionsBar` (both the
  read-only form view and the generic ledger view render it), gated by a new
  `EMAILABLE` set alongside the existing `LINE_EDITABLE`/`PAYMENT_EDITABLE`.
- **This is still Phase 2 of several** — no outbound record of an emailed
  Bill/Estimate/PO is kept anywhere (no `communications` row, no activity
  timeline entry) the way an Invoice's AR emails already are; that's Phase 5
  (Audit history) territory, not solved here. Recipients are always typed or
  taken from the party's own email on file — there is no template/customize
  system for these bodies yet (Receivables already has one, for AR chase
  emails specifically; extending it to every document type is a separate,
  unscoped ask).

## QBO form-parity sweep — Phase 1: Print + Download everywhere (2026-10-24)

Client: *"Can you match all forms with the QBO?... Every form is missing even
basic functions: Like Print Button, Download Button."* Audited every document
type against QBO's own action bar before building anything (Print, Save as
PDF, Email/Send, Make Recurring, Duplicate, Attachments, Audit history) —
confirmed via explicit scope question that "full QBO parity" is the goal,
staged the same way every other large spec in this file is staged (Phase
1/2/3…), starting with the piece the client named directly.

**What was actually true before this pass** (corrected a wrong first
assumption — not literally "every form" was missing these): Invoice, Sales
Receipt, Credit Note, Refund Receipt, Bill, Expense, Supplier Credit already
had Print + Download PDF once reopened via `/accounting/transactions/[id]`.
Estimate/PO/SO had them too, but only as small icons in the list row
(`components/trade-doc-list.tsx`), never on the document's own open/edit
screen. **Payment, Bill Payment, Transfer, Bank Deposit, and Manual Journal
Entry had neither anywhere** — confirmed by reading `DOC_META` in
`lib/accounting/document-print.ts`, which had no entry for any of them.

- **Payment / Bill Payment now print as what they actually are: a receipt /
  remittance, not an invoice.** The old journal-line fallback
  (`loadLedgerDocumentForPrint`'s "no stored payload" branch) excludes
  Accounts Receivable/Payable AND Bank lines to keep item lines clean on a
  real invoice — but a Payment's only two lines ARE exactly Bank and A/R (or
  A/P), so that fallback would have produced a blank, $0.00 "receipt" the
  moment anyone clicked Print. Caught and fixed before it shipped, not after:
  a new `SETTLEMENT_TYPES` branch builds the printed lines from what the
  payment was actually **applied to** (`linksFor`'s "payment"/"credit"
  relations — the same data that already feeds the Collections Board's
  Linked Transactions panel), one row per invoice/bill settled, with any
  unapplied remainder shown as "Unapplied (on account)". The accent total box
  reads "Amount received"/"Amount paid" (new `doc.totalLabel` field on
  `PrintDocument`, defaulting to the existing "Balance due"/"Total due"
  wording for every other type) rather than "Balance due" — a Payment has no
  balance of its own. `showBank` (our own bank details panel) is suppressed
  for a Payment receipt specifically — telling a customer who already paid
  where to send money reads backwards.
- **Bank Deposit works through the EXISTING payload-based path untouched** —
  its lines are already stored in the same generic `{accountId, amount,
  description}` shape `decorateLines` expects (confirmed by reading
  `documents.ts`'s Deposit branch), so adding its `DOC_META` entry was the
  entire fix; no new branch needed. Its party box reads "—" (no single
  depositor for a multi-source deposit) rather than misattributing it to
  whichever source line happened to post first — correct, not a gap.
  `app/(app)/accounting/transactions/[id]/page.tsx`'s `canPrint` now covers
  it alongside the existing line-item types and Payment/BillPayment.
- **Transfer and Manual Journal Entry are deliberately NOT included in this
  phase.** Both are debit/credit-shaped with no party and no "goods and
  services" or settlement concept — forcing them through the invoice-shaped
  template (`components/print-document-sheet.tsx`) would produce a
  misleading or broken-looking document (no "amount due" makes sense, a
  Transfer has no counterparty to put in the party box). They need their own
  small "journal voucher" template (the same Account/Name/Description/
  Debit/Credit table the on-screen generic ledger view already renders) —
  flagged as the next piece of this phase, not silently skipped.
- **Estimate/PO/SO's own open/edit screen** (`components/new-document-
  form.tsx` — the only place these are ever viewed; they have no standalone
  detail page) now carries its own Download/Print buttons, self-contained
  (reads `cfg.trade` + the component's own `editId` state, needs nothing
  passed in by the page wrapper) rather than requiring every opener to supply
  an `actions` prop the way native documents do. Reuses the exact
  `/api/print/pdf?kind=trade` + `/print/trade/[kind]/[id]` routes the list
  row's own icons already use — no new PDF logic, just a second place to
  reach it from.
- **Not done yet, named rather than silently dropped**: Email/Send inline
  from any document form (would reuse the AR email infrastructure that
  already exists for Invoices, extended to Bills/Estimates/POs — needs a
  sender template + party email resolution per type), Make Recurring (new
  schedule/template data model + an Inngest job), file Attachments (new
  table + storage), and an Audit history panel per document (new event log).
  Each is its own scoped phase, same staging this file already uses
  throughout for large specs.

## The GL nets same-account lines per document — one line per account+dimension, not per item (2026-10-24)

Raised directly against the "Add to Bill" work above: a single Bill against one
Goods Receipt (3 lines: Chicken/Chicken/Salt, all clearing the same GR/IR
account) posted **three separate debit lines to GR/IR** instead of one —
correct in total, but not how a real accounting system presents it, and the
client's own words on this: *"Accounting system is the solid stone for any
organisation: they will never tolerate anything which does not make sense."*
Researched against SAP, Oracle, NetSuite and Odoo before building, per the
explicit ask to "build once rather than back & forth changes":

- **The majority pattern (SAP FI document summarization, NetSuite's GL Impact
  view, Oracle Subledger Accounting) posts ONE GL line per account+dimension
  combination per document** — PO/receipt-line-level matching detail lives in
  a subledger/assignment field, not as separate GL rows. Odoo is the outlier
  (one journal item per invoice line even on a shared account). The decision
  here follows the majority: the GL is a summary of financial impact, not a
  transcript of line items — this app's own Items table on the document,
  `goods_receipt_lines`, and `transaction_links` already ARE that subledger,
  so nothing is lost by not re-exploding the GL.
- **`lib/ledger.ts`'s `postJournalEntry` — the single GL writer every poster in
  the app goes through — now runs every entry's lines through `netLines`
  before validating/inserting.** It collapses lines that share the exact same
  `accountId` + **every** posting dimension (class/location/cost centre/
  project/name/currency/exchange rate) into one row, summing debit/credit (and
  `fxDebit`/`fxCredit` where present); a debit and a credit on the same
  account+dimensions net to one line in whichever direction survives, and a
  group that fully cancels out within one document is dropped entirely. **A
  singleton group — the overwhelming majority of documents, which never put
  two lines on the same account — is returned completely untouched**, so this
  changes nothing for any document type unless it genuinely has two+ lines
  landing on the same account+dimensions. Built ONCE at the engine level
  (not per-poster) deliberately: `billFromReceipts` was the reported case, but
  the identical pattern (two lines on one account) can happen on an Invoice,
  Expense, or any other document type — fixing it in one choke point is what
  "build once" means here, matching how `resolveLocationId`/
  `fetchQboInvoicePayInfo` already centralize their own single-decision rules.
- **The netted line's description is the document's own memo** (e.g. "Bill for
  goods received (GRN-0003)"), not a comma-joined item list — confirmed with
  the client before building. Falls back to the first line's own description
  only when no memo is given (e.g. a bare manual entry).
- **Verified safe to do at the engine level, not just assumed**: grepped every
  `createLink`/`transactionLinks` call site — none keys a link to a specific
  `journal_lines` row by its position in the array posted to
  `postJournalEntry` (every link is header-level, `toId: entry.id`, amount-
  based). Every report (`financials.ts`, `reconcile.ts`, trial balance,
  general ledger) aggregates by account over however many rows exist, so
  fewer, larger rows produce byte-identical totals — confirmed by the full
  686-test suite passing unchanged plus 11 new tests
  (`tests/ledger-netting.test.ts`) pinning the merge, the per-dimension
  non-merge cases (class/location/cost centre/project/name/FX rate), the
  description rule, and the fully-self-cancelling-group drop.
- **Not the same bug, fixed in the same session**: the Bill's "Related
  transactions" panel linked every row (including `GoodsReceipt`/
  `PurchaseOrder`/`Estimate`) to `/accounting/transactions/[id]`, which is a
  `journal_entries.id` route — those three types' `id` points at
  `goods_receipts`/`trade_documents` instead, so opening a GRN from a Bill
  errored. Fixed in `app/(app)/accounting/transactions/[id]/page.tsx`
  (`relatedRow()`): those three render as plain non-clickable rows (the same
  "no detail page yet" rule the Supplier/Customer transaction feeds already
  use), and `SalesOrder` — which DOES have a real detail page — now links
  there instead of to the wrong route.

## "Add to Bill" reworked: stage, don't post — and a view-link fix (2026-10-24)

Direct feedback on the first version (previous section, below, kept for the
history): *"The bill automatically added the lines and saved the bill —
didn't give user chance to review any other thing - I even did not put the
bill number which is supposed to be the supplier's number."* Plus: *"A user
could create a bill for multiple GRNs"* and *"Suggestions needs to be on the
right side."* All three are now fixed — the "immediate post" design in the
section below is **superseded**, not just extended.

- **"Add" now STAGES, it never posts.** A Purchase Order's addable
  (non-stocked) lines are pushed straight into the Bill's own, still-editable
  Items table (`addPoToBill`), tagged with `poId`/`poLineId` — the user can
  edit qty/rate/tax, add another PO's lines, type the Supplier ref/Bill No.,
  pick the date, then press the form's own Save. A Goods Receipt is added to
  a `stagedReceipts` list (`addReceiptToBill`) instead — several receipts can
  be staged and billed together in ONE call. Nothing touches the server until
  Save.
- **Save branches, once, at the top of `submit()`**: if any receipts are
  staged, it calls `billFromReceipts` (`receiptIds`, the form's own
  `date`/`dueDate`/`reference`/`memo`) and returns — the Items/Accounts
  sections are hidden whenever a receipt is staged (shown in their place:
  a read-only "Goods receipts on this bill" list, fetched from the existing
  `GET /api/inventory/receiving/bill?ids=`) for the same reason the two can't
  combine in one entry: a receipt's lines post to GR/IR clearing, not a
  normal expense/item account. With no receipts staged, Save posts the Bill
  exactly as before — PO-staged lines are now ordinary payload lines, just
  carrying `poLineId`.
- **Closing out a staged PO line's progress** — advancing its billed amount,
  recomputing the PO's status, creating the `po_bill` link — now happens
  inside `lib/accounting/documents.ts`'s `postDocument` itself
  (`closePoLinesOnBill`, called from the existing Bill-bridging tail), since
  lines from SEVERAL POs can land on one Bill here, unlike `convertTradeDoc`
  which only ever closes one PO at a time. **Deliberately duplicates a small
  piece of `convertTradeDoc`'s own tail logic rather than importing it** —
  `trade-documents.ts` already imports `postDocument` FROM `documents.ts`, so
  the reverse import would be circular. The one simplification versus
  `convertTradeDoc`: this path's `po_bill` link amount is net-only, no
  tax-rate lookup, since the net `invoicedAmount` — not the link's own amount
  — is what actually decides whether a PO line counts as billed.
- **Panel moved to the right side of the form**, QBO-style, running the full
  height of the header + Items area (Memo/Totals/footer stay full width below
  it). The sheet widens to `max-w-[1560px]` only for Bill, so the panel adds
  space rather than squeezing the existing columns. Implemented with a
  `display: contents` wrapper for every OTHER document type, so nothing about
  Invoice/PO/Expense/etc.'s layout changed — only Bill's own two-column
  branch is new.
- `bill-suggestions`' PO lines now carry full editable-line data (item, qty,
  rate, tax, dimensions), not just `{lineId, amount}` — needed so a staged
  line is a real, editable Items row rather than an opaque lump sum. A line
  with nothing billed yet shows its true ordered qty/rate; a line a PRIOR
  bill already partly covered (via `convertTradeDoc` or an earlier staged
  bill) degrades to one lump-sum row at qty 1, since there's no "remaining
  quantity" to attach a rate to without risking double-counting.
- **Separately, a real bug in the unified Supplier Transactions feed (shipped
  the same day, prior section)**: every Bill row's "View" linked to
  `/payables/bills/[id]` — the QBO/Xero-sync approval-workflow screen — even
  for a **native** bill, which has no approval record there and so can't be
  opened from it. A native bill's real document lives in `journal_entries`,
  viewed at `/accounting/transactions/[entryId]` — the exact page the same
  feed's Expense/VendorCredit/BillPayment rows already link to. Fixed by
  branching on `apBills.source`: `"native"` → `/accounting/transactions/
  [entryId]`, anything else → the existing `/payables/bills/[id]`.

## "Add from purchase order or goods receipt" on the New Bill screen — v1, superseded above (2026-10-24)

Requested directly against QBO's own "Add to Bill" panel (screenshots of a QBO
Bill form listing open POs down the right side, each with an "Add" button that
links its lines onto the bill). Built as `GET /api/accounting/bill-suggestions
?supplierId=` + a panel in `components/new-document-form.tsx`, shown on the
Bill screen once a supplier is picked.

- **This version's central scope decision — immediate posting on "Add" rather
  than staging into a reviewable draft — was reversed the same day** (see the
  section above). Kept here only for the historical reasoning: the trade-off
  was single-source `convertTradeDoc`/`billFromReceipts` calls (simple, zero
  new posting logic) versus a multi-source staged draft (what was actually
  wanted, and what shipped above instead).
- **A PO line for a stocked item is never offered — this part is unchanged.**
  See `convertTradeDoc`'s own doc comment a few sections below — billing a
  stocked item straight from a PO (skipping the Goods Receipt) is exactly how
  BILL-0004 double-counted stock in production. `bill-suggestions` computes,
  per PO, which lines are addable (`!isTracked`) vs which still need
  receiving first (`hasStockedRemaining`, shown as a note rather than
  hidden).
- Registered in `lib/modules.ts`'s `API_OWNERS` (owner `"accounting"`) —
  `tests/module-gating.test.ts`'s reverse-completeness check catches an
  unregistered route exactly like this, which is how the omission was caught
  before shipping.

## Receiving two items in one visit was creating two GRNs (2026-10-24)

Reported: "In a single receiving - I received two items: but it created two
GRNs." Traced to the UI, not the backend — `lib/inventory/receiving.ts`'s
`postGoodsReceipt` already fully supports a multi-item, multi-line receipt in
one document (`lines: ReceiptLineInput[]`, one journal entry, one `GRN-`
number), and `AdhocReceive` (the "Receive without a PO" path) already uses
it correctly. The PO-linked path did not: `ItemsHub` (the PO's line list) →
click ONE line → `LotCapture` (lot/batch capture for that line) → its old
`submit()` POSTed immediately. Two lines touched in the same visit meant two
separate POSTs, each its own GRN, PO-linked but otherwise unrelated documents.

- **Fix: stage, don't post, per line.** `LotCapture`'s action is now
  `stage()` — it validates and builds the same `payloadLines` as before, but
  hands them to a new `onStage(lineId, draft)` callback instead of calling
  `fetch`, then returns to `ItemsHub` via the existing `onBack`. `ReceiveDrawer`
  holds the staged lines in `drafts: Record<lineId, DraftLine>` (`DraftLine`
  = `{ itemName, baseUom, qty, lines }`), keyed by PO line id so re-opening an
  already-staged line resumes exactly what was entered (qty stays in BASE
  units — the convention every row already used — so the unit picker
  re-displays correctly once `unitOpts` loads; the lot-suggestion `useEffect`
  is skipped for a reopened draft so it can't silently overwrite a lot number
  already typed).
- **One `postReceipt()` in `ReceiveDrawer`** combines every staged line
  (`Object.values(drafts).flatMap(d => d.lines)`) into a single POST to
  `/api/inventory/receiving` — exactly the shape `AdhocReceive` already sends,
  just assembled from several `LotCapture` visits instead of one flat form.
  Approval-threshold staging (`requiresApproval`/`pending`) now applies to the
  combined receipt total, not per line — the right scope, since it's one
  document.
- **`ItemsHub` is now the staging ground**: each line shows a "Staged: X qty"
  badge (green border) with a "Remove staged" action once captured, a banner
  summarizing how many items are staged, and a sticky `DrawerFooter` with
  "Post receipt (N items)" — disabled until at least one line is staged.
  Drafts are cleared on leaving the PO (`backToHub`/`openPo`) or once the
  combined receipt actually posts; a failed post leaves drafts intact so nothing
  typed is lost on retry.
- **Not changed**: `AdhocReceive` (already correct), `postGoodsReceipt` itself
  (already multi-line), PO progress/`receivedQty` advancement, the Goods
  Receipt detail/void routes. This was purely the PO-linked capture UI's
  immediate-post habit.

## Unified Supplier/Customer Transactions — every document lands under the party (2026-10-24)

Reported by the client, after I'd proposed a narrower fix (just add Goods
Receipts to the Supplier tab): **"Thats not correct — Every supplier related
transaction should land under supplier, similar to QBD, same for the
Customers."** Scope was confirmed via explicit question before building:
every document type where a Supplier is specified (Bills, Expenses, Vendor
Credits, Bill Payments, Purchase Orders, Goods Receipts), plus closing the
two gaps already known to exist on the Customer side (Sales Orders,
Shipments) in the same pass.

- **The Customer feed (`app/api/customers/[id]/transactions/route.ts`)
  already existed and was the template** — it aggregates Invoice/Credit
  Memo/Payment/Refund Receipt/Journal Entry/Deposit/Cheque Expense/Estimate
  into one chronological feed, QBO's own Customer → Transactions tab shape.
  It only had two gaps: Sales Orders and Shipments (both native,
  non-accounting document types with no prior feed at all) — both added.
- **The Supplier side had NO equivalent** — `app/(app)/payables/suppliers/
  [id]/page.tsx` had a Bills-only "Transactions" tab and a completely
  separate "Purchase Orders" tab, with Expense/Vendor Credit/Bill Payment/
  Goods Receipt appearing nowhere on the supplier at all. New
  `app/api/payables/suppliers/[id]/transactions/route.ts` mirrors the
  customer route's shape exactly, sourced from:
  - **Bills** — `ap_bills.supplierId`, already the bridge/mirror table for
    BOTH native-bridged (`bridgeNativeBill`) and QBO/Xero-synced bills, so
    this alone covers both org types.
  - **Expense / Vendor Credit / Bill Payment** — these have **no bridge
    table at all** (only Bills are mirrored). They're read straight from
    `journal_lines`/`journal_entries`, filtered on
    `nameType="Vendor" AND nameId=<supplierId>` (the document's own control
    line, stamped by `lib/accounting/documents.ts`'s `name()` helper) and
    `sourceType IN (Expense, VendorCredit, BillPayment)`. **This is
    native-only by construction** — a QBO/Xero-synced org has no local copy
    of these transaction types, so the query correctly returns nothing for
    them rather than guessing or faking a row.
  - **Purchase Orders** — BOTH of the two real PO tables this app carries
    are shown (see "known, deliberate duplication" below in this file):
    Payables' own `purchase_orders` (has a confirmed detail page,
    `/payables/purchase-orders/[id]`) and the native `trade_documents` kind
    `"PurchaseOrder"` (feeds Receiving; no confirmed standalone detail page
    yet, so its row's `viewHref` is `null` — shown read-only rather than
    linking somewhere unverified).
  - **Goods Receipts** — `goods_receipts.supplierId`; also `viewHref: null`
    for the same reason (no confirmed detail page).
  - Sign convention mirrors the Customer feed: Bill is "+" (increases what's
    owed), Expense/Vendor Credit/Bill Payment are "-" (reduce it) — the same
    relationship Payment/Credit Memo have to Invoice on the AR side.
- **`components/transactions-tab.tsx` (the shared `TransactionsTab`
  component, already used by Customer and Project detail pages) gained a
  `scope="supplier"` mode** rather than a second component being built —
  `CUSTOMER_FILTERS`/`SUPPLIER_FILTERS`/`typeFiltersFor(scope)` for the type
  dropdown, a `viewHref?: string | null` field on `Txn` so a row can declare
  its own "View" destination (or explicitly declare it has none, vs. a
  customer row that never sets the field and falls back to the old
  Invoice/Credit-Memo-only logic), and the summary strip's "open balance"
  type switches to `"Bill"` for supplier scope (was hardcoded `"Invoice"`).
- **The old Supplier page's separate "Purchase Orders" tab was removed
  entirely** — POs now appear inline in the one unified feed, matching how
  Estimates already sit inside the Customer feed rather than their own tab.
  `PurchaseOrder` interface, `pos` state, `POsTab`, the old `SupplierTransactions`
  component, and their now-dead helpers (`txnStatusBadge`, `withinDateRange`)
  were deleted from `app/(app)/payables/suppliers/[id]/page.tsx`. The `bills`
  state/fetch was KEPT — the Overview tab's aging buckets still depend on it.

## Send Invoices: one email per customer ENTITY, not per customer (2026-11-26)

Reported: a batch send to one customer (Amhola, three projects) put every project's invoices in one email addressed to
every contact on any of them, and a recipient replied that he had nothing to do with that project. One email per
CUSTOMER (the earlier fix, `lib/send-grouping.ts` header) was still too coarse: a customer's projects can belong to
different organisations.

- **Inside a customer, rows join into one entity when they share** a corporate domain, a project (a project may have
  contacts at several organisations; they stay together), or the exact same personal address. Different domains and
  different projects = separate emails, each with its own `{ref}`, statement and portal link.
- **A personal mailbox domain (gmail, outlook, yahoo…, `isConsumerDomain`) never links rows**, because two people at
  gmail.com are strangers and invoices are often under NDA. A personal address on only SOME of an email's invoices
  still sees them all, so the group carries a `warnings` entry and the modal shows "Check before sending".
- Group keys: `custId` when a customer has one entity (unchanged, so existing `toOverrides` still apply),
  `<custId>@<sorted link tokens>` when it has several (derived from the content, so the browser and the server agree
  without sharing an index). Explicit domain merges now claim GROUP keys, not customer ids, so ticking a shared
  domain pulls in only the entity on that domain.
- A merged email that spans several organisations is still a deliberate, ticked opt-in.
- **Prior reference numbers (2026-11-26).** The customer cannot tie a new email to the earlier ones, so the email
  footer and the attached statement list the references already used for THIS email's invoices
  (`lib/prior-references.ts`, loaded by `sendGroupEmail` from outbound, non-draft, email-channel `communications`).
  Heading "Reference Numbers of Prior Notifications" (neutral: never "chase"/"reminder", the customer reads it); dates
  **DD-MMM-YYYY** via `formatRefDate`, built from the parts. Grouped by reference with its date and invoice count;
  the email shows the latest five ("+ N earlier, listed in the attached statement"), the statement lists all with
  invoice numbers. Hidden on a first-time send. Only the bulk-send path passes it: the Board's own statement export
  and the chase crons do not yet. Not verified in a browser or against a real send.
- **Not verified in a browser.** tsc clean, `tests/send-grouping.test.ts` (23 tests). The invoice's own
  `billingEmail` wins over the customer's, so an invoice with no own contact falls back to the customer email and
  groups with whatever shares that domain.

## Customer Inbox: every customer as one conversation (2026-12-01)

`/conversations` (Receivables sidebar, "Customer Inbox"). Prototyped as artifacts first (the Customer Responses screen
was judged "like Windows 95": every row red, three identical buttons, no context). It REPLACED the old
`/responses` page (deleted, not kept as a fallback; `next.config.js` redirects `/responses` to `/conversations`, and the
sidebar badge and dashboard widget point at the inbox). `components/responses-inbox.tsx` stays because the rep portal still
renders it, and `/api/responses` stays because the inbox, badge and widget read it. `/inbox` (flat Communications list)
is untouched.
- **Found by looking at EDC's real data (2026-12-01): 3 of the 7 "Needs attention" disputes were on invoices already Paid
  and Closed (#8449, #8196A, #8151), balance 0, dispute still Open.** Nothing closes a dispute when its invoice is paid. Those
  customers have no open invoice so they are not in the inbox list; a strip above the list ("N disputes are still open on
  invoices that are already paid", Review) lets a person close them in one go as "Invoice paid". Nothing auto-closes them.

- **One thread per customer, built by `lib/conversation-thread.ts` (pure, 18 tests).** Sources are existing:
  `communications` (emails both ways, `Note`, `Phone`/`Meeting`, `StageChange`, the `Dispute` lines the dispute route
  writes), `invoice_disputes` and `invoice_promises` (both from `GET /api/responses`). `Promise`-channel comms are
  skipped because the commitment card already shows them. **`Portal` comms are NOT skipped (fixed 2026-12-07):** every
  customer-portal submission is one inbound `Portal` communication (`lib/portal-response.ts`) whose body joins the
  "Committed to pay…" / "Dispute: …" lines with the client's own free-text note, and a comment sent with no date and no
  dispute exists NOWHERE else. `portalNoteText` strips the commitment/dispute lines (their cards show them) and what is
  left is a customer message ("Customer portal"). It was skipped at first on a wrong assumption, so portal comments never
  reached the inbox. Rows for several invoices fold on the note text, not the per-invoice subject.
- **One email to N invoices is N rows sharing a `refNumber`; the thread shows it once** with every invoice chip. Disputes or
  commitments that arrived together fold into one card (`recordIds` keeps every id, so Acknowledge/Resolve act on all).
- **No read tracking exists, so nothing is called "unread".** The badge is `awaiting`: customer messages and open disputes
  since our last reply. An acknowledged dispute (Under Review) counts as answered.
- **Status is derived, not stored.** "Needs me" = Workspace section `now` OR awaiting > 0 (reuses `buildWorkspace`, so the
  next step and collectable/blocked agree with the Board). There is NO snooze or "mark done" yet: they need a stored
  per-customer state (a table) and were left out rather than faked in the browser.
- **Sending is inline in the composer, with the drawer's controls.** The send state and `send()` were extracted from
  `SendInvoicesModal` into `components/send-invoices/use-send-invoices.ts`; `send-panel.tsx` has two layouts over it:
  `SendPanel` (the drawer's long form, which the Board, Workspace, customer and invoice pages still open) and `SendInline`
  (To per recipient, CC + CC the rep, Subject, Statement / Invoice PDFs / Portal link pills, shown above the message box).
  So one email per customer entity, its own `{ref}`, per-recipient To, CC the rep and the attachments all apply in both, and
  a fix to grouping or copying lands in both. `initialBody` (even empty) wins over the org's default template. There is no
  second "review" drawer in the inbox: the controls above the message are the review, and Send sends. `tests/email-ref-template`
  now guards the hook file (where the default subject lives) and `tests/send-inline-render` guards the inline controls.
  Notes/calls post to `/api/communications` (customer-level, no invoice); a commitment posts one `/api/invoices/[id]/promises`
  per ticked invoice; a dispute is acknowledged/closed through `PATCH /api/disputes/[id]`. "Invoice stands" closes it as Rejected.
- Replies reach the app only via the IMAP poll (`/api/email/sync-inbox`, manual or nightly), matched to the outbound email
  by message id, so the thread is not real-time and a fresh email that answers nothing of ours may never appear.
- **Not built / not verified**: snooze, mark done, tagging a colleague (a note is team-only but notifies nobody), attachments
  on messages (the app does not store them), average days-to-pay in the history panel. The page was typechecked and the
  whole suite passes, but it has NOT been opened in a browser against real data (the dev login could not be completed here).
  `openBal` is duplicated from `app/(app)/board/page.tsx` (not exported); keep them in step.

## Email History: one row per email, with who, what and about whom (2026-12-06)

Reported: the screen showed only run counts ("60 records, 60 OK") and said "All 60 rows imported successfully" when
opened, so a person could not tell who got what. It was Job History filtered to `op=send`. It is now its own page,
`/email-history` (sidebar "Email History"), reading `communications`, not the batch engine.

- **One row per email.** An email to N invoices is stored as N `communications` rows sharing a `refNumber`;
  `lib/email-history.ts` (pure, 16 tests) folds them back (by customer + reference, else message id, else same text in the
  same minute) so a row carries every invoice and every project on it. Columns: Sent, Customer / project, To (+CC),
  Reference, Invoices, Invoice total, Included, Sent by, Status; click a row for the whole email (recipients, subject, the
  intro text, invoices with amounts, message id) and a link to the conversation in the Customer Inbox (`?customer=<id>`).
- **Invoice amounts are the invoice TOTAL, not what is owed** (`invoices.total`): the history records what was sent, and
  the balance has since moved. The drawer says so.
- **Failed sends come from the run's own results** (`batch_jobs.results`, `ok === false`), because a failed send is never
  logged as a communication. They carry only customer, recipient, invoice count and the reason. Reps do not see failures
  (they identify customers by name only, so they cannot be scoped).
- **Migration `0152` adds `communications.cc` and `communications.attachments`** (nullable). `sendGroupEmail` now records
  the CC actually sent (typed + rep, via `mergeCc`), what was ACTUALLY included (`statement` only if built, `invoices` only if
  at least one PDF was fetched, `portal` only if a link was minted), the sender's name (`sender`) and id (`author_id`; the
  bulk-send route also now sets `batch_jobs.user_id`, which it never did). **Emails sent before 0152 have none of these and
  the screen says "Not recorded"; `[]` (recorded, nothing included) is a different fact from `null`.** Single sends from the
  invoice page and the free-text composer do not record CC/attachments yet (they use other code paths).
- Rep scoping matches `/api/responses` (project rep else customer rep, plus direct reports). `?job=<run id>` shows one
  run's emails (the send drawer's "View in Email History" link) and is how a failed row is traced to its run.
- Job History (`/batch/history`) still serves import/export/delete runs; `op=send` there is no longer linked from anywhere.
- **Not verified in a browser** (typecheck + tests only), and migration 0152 had not been run against any database when this
  was written; it runs in `vercel-build`.

## Key domain concepts

- **Collections Board** (`app/(app)/board/`, `components/board-list.tsx`): the
  daily working screen. Rows = open invoices, grouped Customer→Project.
- **Stage** is the single dynamic state per invoice. The pill shows the richest
  state: Escalated (`→ Owner · Type`), Disputed (`· reason`), **Broken
  commitment** (a promise whose date has passed — shown in red, NOT "Committed"),
  Committed (`· date`), or a plain stage. Escalation/Committed/Disputed each open
  an inline picker. Stage & customer response are unified: `recomputeInvoiceState`
  in `lib/portal.ts` syncs promise→Committed / dispute→Disputed and reverts.
- **Colour on the board means EXCEPTION, nothing else.** `lib/stages.ts` owns
  the rule: `isExceptionStage()` (Disputed / Escalated / On Hold — keyed on the
  immutable `key`, never the renameable label) earns a filled chip via
  `stageChipClass()`; every other stage is quiet text plus a `stageDotClass()`
  hue dot. Four places render a stage (invoice row, customer band, project
  band, the activity popover's stage-change event) and all four go through
  these helpers, so a stage can't gain or lose colour depending on which branch
  drew it. Derived states rank above plain ones: **Broken commitment is
  deliberately hotter than Disputed** (the customer named a date and missed
  it); a live Committed reads quiet, because a commitment is good news.
  ⚠️ **Never use `STAGE_COLOR_CLASSES[...].badge` on a dark surface** — the
  `bg-stone-100 text-stone-700` pair is LIGHT-mode steps, and under the default
  dark `:root` `--st-100` is rgb(245 245 244), so it renders as a near-WHITE
  pill on the near-black board. Worse for accents: `accentSteps` only routes
  200–500 through CSS variables, so `bg-blue-100` falls through to a literal
  Tailwind pastel that ignores the theme entirely. Only the 200–500 steps
  (`.dot`) are theme-aware.
- **Escalation types** (`lib/escalation-types.ts`): stage stays "Escalated"; the
  *type* (Handed Over, Final Account, Retention, Legal, etc.) is the "why".
- **Promise lifecycle** (`invoice_promises.status`): `Active` on creation →
  `Superseded` when a newer promise replaces it (response route) → `Broken` or
  `Met`, both written by the daily cron sweeps in `app/api/cron/route.ts`. The
  kept sweep runs BEFORE the broken one so an invoice paid *on* its promise
  date counts as kept. `Met` had no writer at all until 2026-09-15 — kept
  promises just stayed `Active` forever, which made the ledger one-sided
  (only evidence against customers) and would have skewed any kept-rate or
  reliability metric built on it. Both sweeps skip soft-deleted invoices
  (`invoices.deleted_at`) — flipping a promise to Broken on an invoice
  QuickBooks has deleted blames a customer for a document that no longer
  exists. On-time vs late comes from `invoices.paidAt`
  (the settling document's own date), sliced as a string — it's a YYYY-MM-DD
  varchar, and round-tripping it through `Date()` re-introduces the timezone
  shift that column exists to avoid.
- **Linked transactions** (`transaction_links` table, `lib/accounting/links.ts`):
  a bidirectional, amount-tracking relationship graph — the native equivalent
  of QBO's `LinkedTxn`. Used for Estimate/PO→Invoice/Bill conversion,
  Payment/BillPayment→Invoice/Bill (incl. credit application), GR→Bill,
  Shipment→Invoice, and Deposit→Payment sweeps (`relation: "deposit_sweep"`,
  wired in `lib/accounting/documents.ts`'s Deposit branch via the form's
  optional payment picker). `fromLineId`/`toLineId` (migration `0064`) let a
  link target a specific `journal_lines`/`trade_document_lines` row, not just
  a document header — matching QBO's `TxnLineId`. No FK on `from_id`/`to_id`
  (or the line variants) — the type is polymorphic across
  `trade_documents`/`journal_entries`/their line tables, so a real FK isn't
  possible without a discriminated schema; same tradeoff QBO itself accepts.
  QBO/Xero-synced orgs use a **separate, parallel** mechanism —
  `paymentApplications` (`lib/qbo-sync.ts`, raw-QBO-id-keyed, feeds
  `lib/ar-aging.ts`) — because their invoices/payments live in their own
  mirror tables (`invoices`/`payments`), not the native GL; this is the
  already-tracked, much larger Accounting Core unification, not solved here.
  `linksForAny()` bridges the two on the READ side only (merges
  `transaction_links` with a `paymentApplications` lookup into one
  `RelatedDoc[]` shape) so a "Linked transactions" panel works for either kind
  of org without touching the QBO sync write path — see
  `app/(app)/accounting/transactions/[id]/page.tsx` (native) and
  `app/(app)/invoices/[id]/page.tsx` (QBO-mirror) for the two consumers.
- **Board composition strip — per currency, and a click is the segment itself**
  (2026-09-25). One strip per currency (`classifyCompositionByCurrency`); it
  used to sum every currency into one total labelled with the largest. Clicking
  a segment sets `cf.comp` (+ `cf.compCcy`) and filters with
  `compositionKeyOf` — the SAME first-match rule the strip counts with. The old
  click applied stage/response filters that ignored the rule's priority (an
  escalated invoice with a promise is not "Committed"; an overdue disputed one
  is not "In Collection"), so the board showed a different set than the count.
- **Due dates on the board, Payables, AR report, both portals' escalation
  screens, the customer statement and the bill PDF** now go through
  `formatDateShort`. Each built `new Date(dueDate)` — UTC midnight, a day early
  west of Greenwich — which the old guard missed because it only knew the
  `+ "T00:00:00Z"` form. A new guard covers `new Date(<dueDate>)` and local
  `fmtDate` helpers built on `new Date()`, with an allowlist for real timestamps.
- **Receivable Composition** (`lib/receivable-composition.ts`): shared classifier
  splitting open AR into workable / blocked / not-yet-due groups. Powers the
  Dashboard widget and the Board's click-to-filter strip. Chart colors are
  validated per theme (3 semantic hues: rose=blocked, sky=workable,
  emerald=current) — don't hand-pick a hue per category.
- **QBO Reports API:** modernized (`testing_migration=true`) is validated and in
  use. `app/api/reporting/[type]` serves native QBO/Xero reports (Reporting
  module, gated by `organisations.reporting_enabled`).
- **Owner escalation portal** (`app/owner-portal/[token]/`): no-login, token-auth,
  30-day expiry, ownership re-checked live on every request.
- **Inventory & manufacturing (perpetual, FIFO by lot):**
  - **Item kinds** (`lib/inventory/item-kinds.ts`) are the single source of truth
    for accounting behaviour. `apItems.productType` ∈ FinishedProduct | StockItem
    | RawMaterial | WorkInProgress | NonInventory | Service. Each declares
    tracked/sellable/buyable/producible/consumable. `kindOf()` normalises;
    `qboItemType()` keeps the legacy `itemType` (Service/Non-Inventory/Inventory)
    in sync for reporting. Tracked items carry `assetAccountId` + `cogsAccountId`
    (default to the **Inventory Asset** / **COGS** system accounts, added to
    `SYSTEM_ACCOUNTS`, resolved by subtype `Inventory` / `SuppliesMaterialsCogs`).
  - **Valuation engine** (`lib/inventory/valuation.ts`): a LOT (`inventory_lots`)
    is a dated FIFO cost layer. `commitReceipt` creates one on purchase/production;
    `planIssue`/`commitIssue` relieve oldest-first (or specific picked lots) at
    exact cost; `reverseInventoryByEntry` unwinds a document's lots/movements
    (refuses if stock was consumed downstream). `recalcItemCache` recomputes the
    cached `on_hand_qty`/`inv_value` from open lots after every change (neon has
    no transactions — plan read-only, then commit, then recalc). Every movement
    is logged in `inventory_movements`.
  - **Posting** (`lib/accounting/documents.ts`): Bill/Expense of a tracked item
    routes the debit to its Inventory Asset (not expense) and creates a receipt
    lot; Invoice/SalesReceipt appends **Dr COGS / Cr Inventory** at FIFO cost
    (home currency, appended after `toHome`) on top of Dr AR/Bank–Cr Revenue.
    Credit notes / vendor credits (returns) don't move stock yet — known TODO.
    The form now carries `itemId` (+ lot no/expiry on purchase lines) to posting.
  - **BOM** (`boms`/`bom_lines`, `/api/inventory/boms*`, `components/bom-register.tsx`,
    `/accounting/bom`): recipe of output←input items. Producing stock against a
    BOM is done through a **Manufacturing Order** (see the dedicated section
    below) — `lib/inventory/mo-completion.ts`'s `completeMoRun` consumes the
    lots allocated to the order and produces an output lot at the summed cost,
    into the same `production_runs`/`production_consumptions`/
    `production_outputs` tables and the same "Production" `BUILD-` numbered
    series a standalone "Build" console used to write to directly (removed
    2026-09-27 — see below); the tables and series predate the MO and are
    unchanged by its removal.
  - **Procure-to-pay (three-way match):** PO (`trade_documents`, non-accounting)
    → **Goods Receipt** (`goods_receipts`/`_lines`, `lib/inventory/receiving.ts`
    `postGoodsReceipt`: Dr Inventory / Cr **GR/IR** clearing + FIFO lot, lot #
    captured here) → **Bill from receipt** (`billFromReceipts`: reuses
    postDocument with GR/IR-clearing lines → Dr GR/IR / Cr A/P). GR/IR is a
    system account (subtype `GRIRClearing`). PO lines carry pack-level ordering
    (`order_uom`/`pack_level`/`units_per_order_unit`/`ordered_base_qty`) +
    `received_qty`/`billed_qty`. UI: `/accounting/receiving`
    (`receiving-console.tsx`). Reports: Open POs / Expected Bills (open GR/IR) /
    Open Bills + inventory Expected-Qty (`/api/inventory/procurement-reports`,
    `components/procurement-reports.tsx`). Every step is bypassable (receive
    with no PO; a direct Bill with inventory items still posts Dr Inventory /
    Cr A/P and makes lots).
  - **Order-to-cash (sales mirror):** Sales Order (`trade_documents` kind
    `SalesOrder`, non-accounting, pack-level ordering from finished-product SKUs)
    → **Shipment** (`sales_shipments`/`shipment_lines`, `lib/inventory/shipping.ts`
    `postShipment`: **COGS at shipment** — Dr COGS / Cr Inventory at FIFO cost)
    → **Invoice from shipment** (`invoiceFromShipments`: Dr A/R / Cr Revenue;
    its lines name the item but carry `costedAtShipment: true`, so the engine resolves the income account and does NOT
    issue the stock or book COGS again — they were booked at the shipment. **Until 2026-11-20 the lines carried no
    `itemId`, which the sales-document refactor (Phase 2) made a refusal, so this path failed for every org**). UI:
    `/accounting/shipping` (`shipping-console.tsx`). SOs are fulfilled via
    Shipping, never converted. Reports: Open SOs / Awaiting Invoicing / Open
    Invoices (`/api/inventory/sales-reports`, `components/sales-reports.tsx`);
    Stock Status shows Committed (on SO) and Available = on-hand+expected−committed.
    Bypassable: ship with no SO; a direct Invoice with inventory items still
    posts revenue + COGS itself. (`receivedQty`/`billedQty` on trade lines are
    reused as shipped/invoiced for SOs.)
  - **Job work / subcontracting** (`job_work_orders`, `lib/inventory/jobwork.ts`,
    UI `/accounting/jobwork`): send owned material to a vendor for external
    processing (knitting, dyeing, ...) and receive it back transformed, still
    owned throughout — neither a purchase (fresh cost, ownership transfers)
    nor a sale (ownership leaves) fits this, so it's its own pattern.
    `dispatchToJobWorker` relieves the sent item's FIFO lots into a new system
    account, **Materials with Job Worker** (subtype `JobWorkMaterials`) — Dr
    clearing / Cr Inventory, no COGS/revenue since ownership never transfers.
    `receiveFromJobWork` creates a lot for the RECEIVED item at (carried
    material cost from that clearing account + a processing fee), and records
    the **fee-only** portion into the ordinary `goods_receipts`/
    `goods_receipt_lines` tables so the ALREADY-EXISTING three-way-match Bill
    flow (`billFromReceipts`) bills the job worker for their charge completely
    unchanged — the material cost never touches GR/IR, so it's never billed
    (correctly: you don't owe the vendor for material you already own).
    Proven end-to-end on a 100k-unit textile scenario (Yarn → Knitter → Grey
    Fabric → Dyer → Dyed Fabric → in-house cut-&-sew production → Shirts):
    the Job Work clearing account nets to **exactly zero** once every dispatch
    is matched by its receipt.
  - **Not yet:** UoM conversion on Bill/invoice/BOM lines (qty assumed base UoM
    outside PO/SO/receiving/shipping); sales/purchase-return inventory;
    standard-cost variances; multicurrency GR/IR & AR/AP FX variance.
  - **Order-linked traceability & delay tracking** (Phase 1-3 of the textile
    roadmap, `lib/inventory/manufacturing-orders.ts`/`jobwork.ts`/
    `lib/accounting/trade-documents.ts`, `app/(app)/accounting/trade/
    sales-orders/[id]/page.tsx`, `inngest/functions/chase.ts`'s
    `supplyChainWatchdog`): `manufacturingOrders`, `jobWorkOrders`, and
    PurchaseOrder-kind `tradeDocuments` all carry an optional `salesOrderId`
    — set at creation via a picker in each console/form, never required, so
    an org not doing make-to-order manufacturing sees nothing new. The
    **Order Production Tracker** (`/accounting/trade/sales-orders/[id]`,
    reached via a "Track" link on each Sales Order row) aggregates every
    linked PO/Job Work/MO plus shipments (`shipment_lines.so_id`, already
    existed) into one timeline — no new per-document detail views, it only
    aggregates existing ones. `jobWorkOrders.expectedReturnDate` (new) and
    PurchaseOrder's existing `expiryDate` (already labeled "Delivery date"
    in the PO form — reused rather than duplicated) are what the daily
    `supplyChainWatchdog` cron compares against `today`, upserting
    `supply_chain_alerts` (resolved, never deleted, once the doc closes or
    the date clears) — same one-sweep-across-every-org shape as the existing
    `brokenPromiseSweep`. Surfaced three places off the one `GET
    /api/inventory/alerts` list: the Tracker's per-step badges, the
    **Delivery Risk** report (`/accounting/reports/delivery-risk`), and a
    new header bell (`components/alert-bell.tsx`) — the first in-app
    notification surface in the app (previously chase-email-only). Material
    reservation/reallocation and planned-vs-actual costing are the next
    phases, designed for but not built — see the roadmap plan for the full
    picture.

## Inventory Chart-of-Accounts mapping — roles & posting groups (2026-09-24)

Phase 2 of the inventory-accounting spec (GAP_REPORT.md is Phase 1). **Posting
never names an account.** It names a ROLE (18 of them, `lib/accounting/account-roles.ts`)
and the item's POSTING GROUP says which of the tenant's accounts plays it.

- **Four group types**: RM, WIP, FP and **TRADING** (`StockItem`, bought and
  resold — decided with the product owner; it sells as goods, so it uses the
  FG roles, but it has its own group and its own seeded stock/sales/COGS
  accounts). `groupTypeForKind` maps kinds; untracked kinds have no group.
- **`lib/accounting/account-roles-server.ts` is the one resolver.**
  `loadItemCostInfo` (valuation.ts) resolves every tracked item through it, so
  `item.assetAccountId` / `cogsAccountId` / `incomeAccountId` on an
  `ItemCostInfo` are the RESOLVED accounts (group role, validated override on
  top) — not the raw item columns. Non-item roles (GRNI, WIP_OPEN_ORDERS,
  SCRAP_LOSS, …) come from `roleAccount(item, role)`.
- **The block lives in `loadItemCostInfo`**: a tracked item whose group has any
  unmapped role throws `AccountMappingError` (a `LedgerValidationError`, so every
  route already returns 400) before anything is planned. One choke point, like
  `resolveLocationId`. Guarded in `tests/architecture.test.ts`, along with "no
  poster looks an account up by subtype" and "no `?? invAssetId` fallback" —
  both proven against the pre-Phase-2 posters.
- **`INV_SUBTYPE` is gone, and the five inventory accounts left
  `SYSTEM_ACCOUNTS`.** `systemAccountId(org, "Inventory")` returned the FIRST
  match, and listing stock accounts in `SYSTEM_ACCOUNTS` seeded a stock ledger
  into every Receivables-only tenant (it runs from ~20 paths). Orgs that have
  the old 1200/5000/5900/2150/1250 keep them.
- **Provisioning is lazy** (`ensureInventoryAccounting`), same rule as locations
  and Suspense. A **native** chart gets the 18 default accounts (+3 trading, +
  an `Inventories` header, blank codes, `is_system_default`, `default_role`)
  and the four default groups. **Existing GR/IR, COGS and Inventory Adjustments
  are ADOPTED**, not duplicated — GR/IR carries every open receipt. The old
  catch-all "Inventory Asset" is deliberately NOT adopted; the R-10 script
  reclasses it. A **synced** chart (any account with `source <> 'native'` —
  judged by the chart, not the token: AM MERCHADISING holds a Xero token and
  keeps its books here) gets the groups only; the tenant maps roles to its own
  accounts, and "Create missing default accounts" creates them LOCALLY. Nothing
  is ever pushed to QuickBooks/Xero.
- **Control accounts**: an account mapped to RM / WIP stock / WIP open orders /
  FG is refused by `postJournalEntry` for `Manual`, `Opening`, `Deposit` and
  `Transfer` entries (mirrored provider entries exempt), and by `postDocument`
  for any ACCOUNT line (no stocked item) on a sales/purchase document. Header
  accounts can never be posted to.
- **What each poster now does**: receipts Cr the item group's GRNI (a receipt
  may credit several); bill-from-receipt Dr the GRNI of each line's item;
  shipments/invoices use COGS_FG or COGS_SURPLUS and SALES_FG / SALES_SURPLUS
  by group, so raw material sold as surplus is no longer refused for "no
  income account"; credit notes on stocked items Dr SALES_RETURNS (stock still
  does not move back — P-14 is a known gap); builds post Cr components → Dr/Cr
  WIP_OPEN_ORDERS → Dr output, netting to zero; job work dispatch/receive/close
  use the SENT item's WIP_OPEN_ORDERS (the received item isn't known at
  dispatch, and the three must hit one account), wastage → SCRAP_LOSS, a gain →
  PRODUCTION_VARIANCE; **transfers post nothing** (P-18) — the per-location
  `inventory_account_id` is no longer read. **A PO line for a stocked item
  cannot be converted straight to a Bill** (`convertTradeDoc`) — that was how
  BILL-0004 double-counted €20,000.
- **Item form**: a tracked item picks a posting group (blank = default of its
  type); its accounts are shown read-only from the group, with an admin-only
  override limited to accounts of the role's type (`components/item-accounting.tsx`,
  server re-checks in `prepareItemAccounting`). An override equal to the group's
  account is not stored. Changing the stock account of an item that holds value
  is refused — remap the group instead. "Purchase cost" is now "Default purchase
  price". There is no separate Finance Admin permission; `company_admin` /
  `super_admin` play that part, as they already gate every item edit.
- **Remap (R-08)**: changing a stock role's account returns 409 with the
  reclass for confirmation; confirmed, it posts a `Reclass` entry dated on the
  effective date, THEN saves the mapping. Whole balance if the old account was
  exclusive to that role; this group's stock value if shared; a shared WIP
  account with a balance is refused.
- **Reports (R-09)**: `/accounting/reports/stock-vs-gl` (per inventory ACCOUNT,
  with the groups posting to it — the GL can only be compared per account) and
  open job-work vs WIP. The same comparison is reconcile check
  `inventory_vs_gl`. Both read-only (`provision: false`): looking at an org must
  never seed its chart. As-at stock value comes from `inventory_movements`
  (transfers excluded); a void deletes its movements, so an as-at date between
  a document and its void can disagree with the GL.
- **Migration 0095** creates the tables and clears item asset/COGS fields that
  merely pointed at the old system Inventory Asset / COGS (a form default, not a
  choice — left in place it would read as an override and keep everything on
  the catch-all). **`scripts/migrate-inventory-accounting.ts`** is R-10: dry run
  by default, `--commit` to apply, idempotent. It reclasses the old account at
  stock valuation per type and REPORTS the residual (AM: €20,180.01, the BILL-0004
  double count + GRN-0035 — GAP_REPORT §C), never plugs it.
  **Run with `--commit` for AM MERCHADISING on 2026-09-24** (JE-0001: 4,427.61
  → Finished Goods Inventory, 15,199.00 → Trading Goods Inventory, 616.00 →
  Raw Materials Inventory; 20,180.01 left in the old 1200 by design). After it,
  `inventory_vs_gl` passes on all four role accounts. The old 1200 is not a
  role account, so that report does not show its residual — look at the
  account itself. The four synced tenants have NOT been run: they would only
  get groups, which lazy provisioning also creates on first use.
- **A group maps only what something posts to** (`rolesForGroupType`,
  2026-09-24, product owner's rule: "only accounts that are practically
  applicable — keep it friendly without compromising what is important"). Raw
  material 8, semi-finished 11, finished 13, trading 8. Each group has its OWN
  stock / sales / cost-of-sales role (never a sibling's — a Raw Materials group
  showing "Finished goods inventory" was reported as confusing). Labour,
  overhead, production variance and scrap loss only on what is PRODUCED
  (semi-finished, finished); purchase price variance only on what is BOUGHT
  (not semi-finished); returns only on finished and trading; WIP open orders on
  everything that can go to a job worker or be built (not trading). **Scrap
  sales is on no group** — scrap is never stock; its income account belongs on
  the non-stock scrap item. Where an ORDER needs a role the item's type lacks
  (trading goods sent to a job worker; a job-work order whose output is raw
  material), `orderRoleAccount` falls back to the default Finished Goods group.
  Job-work wastage/gain at close now read the OUTPUT item's group, as the spec
  says order accounts should. The screen lays each group out by
  `groupRoleSections` (empty sections dropped). 0096 and 0097 pruned the rows
  the lists exclude; the accounts themselves were never touched.
- **Provisioning is idempotent across adoption**: an adopted account keeps its
  own name, so it stands in for its role's base default by `default_role`, not
  by name. Without that, the second run created a duplicate "Cost of Sales –
  Finished Goods" beside the adopted 5000 (caught on the production re-run).
- **Not built (recorded, not forgotten)**: P-03 invoice-price variance into lot
  cost, P-05/P-14 returns to the original lot, P-10 yield-aware scrap, P-11 MO
  close, P-15/P-16 stock count & write-down (their roles exist and are mapped,
  nothing posts to them yet), labour/overhead rates (P-06 — none exist), per-item
  can-be-sold/purchased flags, two tax fields. (Several of these were built on
  2026-09-25 — see the sections below.)
- **The QBO and Xero account syncs now mirror the WHOLE chart** (2026-09-25).
  QBO fetched only six expense-side types and Xero a similar list, so a synced
  tenant had none of its own stock, GRNI, income or bank accounts to map a role
  to. Xero types are stored translated into the app's vocabulary
  (`xeroAccountType`; Xero's code stays in `raw.Type`) — before, a Xero account
  could never pass role validation. Both syncs now set `classification`. Pickers
  filter by type, so the extra accounts only reach the lists they belong in.

### Correction (2026-10-23): native orgs no longer get the 18-account template automatically

The "Provisioning is lazy" bullet above — "a native chart gets the 18 default
accounts (+3 trading)... a synced chart... gets the groups only" — is now
**stale on the native half**. Raised directly: "the inventory account has to
be chosen by the User, not by us... they might want to map [WIP] under a
finished product — and that account they want to create themselves — why are
we creating that? ... Clearing Account is fine — which is really a need."

- **The real distinction isn't native-vs-synced, it's mechanical-vs-structural.**
  GR/IR Clearing and Suspense are genuine plumbing — there is no accounting
  judgment call behind them, a user couldn't design them differently even if
  asked, and they rightly stay system-created on demand (see the sections
  above). Finished Goods Inventory, Raw Materials Inventory, Semi-finished
  Goods Inventory, Trading Goods Inventory, their Sales/COGS splits, Labour/
  Overhead Absorbed, Production/Purchase Price Variance, Scrap & Yield Loss,
  Inventory Adjustments/Write-downs are NOT plumbing — whether to split
  inventory by category at all, and how, is a real chart-of-accounts design
  decision QuickBooks itself deliberately leaves to the user (confirmed: QBO's
  own hard-coded system accounts are a short, fixed list — A/R, A/P,
  Undeposited Funds, Opening Balance Equity, Retained Earnings, Exchange Gain
  or Loss, Reconciliation Discrepancies, Sales Tax Payable — and creating your
  first Inventory item in QBO asks you to pick or create the Asset/COGS
  accounts; QBO never invents a category split or cost-accounting variance
  accounts on your behalf).
- **`ensureInventoryAccounting`** (`lib/accounting/account-roles-server.ts`)
  now calls `provisionInventoryAccounting(orgId, { withAccounts: false })`
  unconditionally — every tenant, native or synced, gets the four default
  GROUPS on first use, every role left UNMAPPED. This is the exact path a
  synced tenant already went through (R-03: never duplicate an external
  chart); native tenants simply weren't routed through it before. Nothing
  breaks on an unmapped role: `loadItemCostInfo` already refuses to post a
  tracked item whose group has one, naming Posting Groups as where to fix it
  — the same safety net synced orgs have always relied on.
  "Create missing default accounts" on the Posting Groups mapping screen
  (`POST /api/accounting/posting-groups/provision`, still passing
  `withAccounts: true` explicitly) is now the ONLY way our suggested accounts
  get created — an explicit ask, never automatic, for every tenant.
- **A quieter side effect, consistent with the same principle**:
  `ensureScrapItem` (creates the "Scrap & offcuts" item against the
  SCRAP_SALES role account) only ran as part of the `withAccounts: true`
  branch, so it no longer fires automatically either — a native org that
  hasn't explicitly provisioned accounts gets no auto-created Scrap Sales
  account OR item, matching the same "nothing invented until asked" rule.
- **Changed with zero production orgs live on native accounting** (confirmed
  directly before making this change — the one paying client is Receivables
  + QBO), so there was no existing data to migrate, reclass or risk orphaning.
  `scripts/migrate-inventory-accounting.ts` (the R-10 one-time reclass script
  for orgs that already had the old catch-all "Inventory Asset") is untouched
  — it's an explicit, dry-run-by-default CLI tool, not a live path, and its
  own `withAccounts: !synced` call still matters for a tenant actually being
  migrated off a pre-existing catch-all account.

## Receiving — count in packs, and manually close an unfulfillable PO line (2026-10-23)

Two related gaps raised against the Receiving screen: "Receive stock" forced
every quantity into the item's raw base unit (type "2560" instead of "4
case"), and there was no way to stop a partially-received PO line from
staying open forever once a supplier would never deliver the rest.

- **Partial receiving across multiple visits already worked before this** —
  `app/api/inventory/po-open/route.ts` only drops a line once its
  `remainingQty` hits zero, so a PO stays on the "In progress" tab and keeps
  offering what's left until it's fully received. That was never the gap;
  the gap was having no way to manually stop expecting the rest.
- **"Count in" picker (`components/receiving-console.tsx`'s `LotCapture`)**
  reuses `orderOptions()` (`lib/inventory/order-options.ts`) — the same
  supplier-scoped pack-conversion helper Manufacturing Order consumption/
  output capture already use — to offer base UoM + the supplier's own unit +
  inner/outer pack, defaulting to whichever unit the PO line was actually
  raised in (matched by `packLevel`). The row's stored `qty` stays in BASE
  units throughout (unchanged `total`/`over`/payload logic); only the
  displayed/entered number is converted live by the chosen unit's
  `unitsPerOrderUnit` — switching units mid-entry re-reads correctly because
  the base value was never lost.
- **Manual per-line close** (`POST /api/inventory/po-lines/[id]/close`,
  "Close remaining" on each line in the PO drilldown): requires a reason —
  this is a buyer giving up on part of an order, not a routine action, and
  it's worth a record. It does **not** touch `orderedBaseQty`/`receivedQty`
  (the true ordered-vs-received history stays honest); `po-open` just treats
  a closed line's `remainingQty` as 0, so it stops being offered and the PO
  drops off the hub once every line is closed-or-fully-received. Scoped
  per-line, not per-PO, by explicit product decision — one short-shipped item
  shouldn't force closing lines still genuinely expected.
- Migration `0109_po_line_close.sql` adds `closed`/`close_reason`/`closed_at`
  to `trade_document_lines`, purely additive (every existing row defaults to
  unclosed) — verified against production with `npm run db:verify` before
  shipping; no other drift introduced.

## Manufacturing orders — nothing posts until Completed; lots are allocated (2026-09-24)

The product owner's lifecycle, and now the only one:

| MO status | Entry | Stock |
|---|---|---|
| Scheduled / Released | none | the output is EXPECTED stock (Stock Status "Expected (PO / MO)") |
| In Progress | none | production picks lots per material; those quantities are ALLOCATED (`lot_allocations`) — on hand, in their stock account, but no other MO, shipment, sale, build or job work can issue them |
| Completed | the one entry | exactly the allocated lot quantities are consumed at their own cost; the output lot is produced; allocations deleted |
| Cancelled | none | allocations released |

- **Allocation is by QUANTITY**, so a lot can be split across MOs. Suggested
  first-expiry-first-out (`lib/inventory/allocation.ts`, pure and tested); the
  user may change it, and `suggested` records whether they kept the proposal.
- **What is allocated is what was used.** Completion consumes the allocations,
  which may differ from the plan; the drawer says by how much. It refuses to
  complete while any stocked material has nothing allocated, and it never falls
  back to FIFO or to a typed cost (`planIssue`'s `exactPicks` mode reports a
  shortfall instead of costing one). That closes the worst gap in the MO path:
  completion used to draw shortages at `apItems.unitCost`, driving stock
  negative in the GL only.
- **`planIssue` subtracts other orders' allocations by default.** Only a stock
  transfer passes `ignoreAllocations` — moving an allocated lot changes where it
  is, not whose — and `tests/architecture.test.ts` pins that.
- **The MO keeps its own copy of its materials** (`mo_materials`, 0098), taken
  from the BOM on creation and re-taken when its outputs or BOM change, which is
  refused once anything is allocated. A later BOM edit therefore never changes
  an order already planned. Orders from before 0098 get their copy the first
  time they are opened. (The per-pack COST split at completion still reads the
  BOM's output lines — the quantities are the MO's.)
- **In Progress → Released is refused while lots are allocated** (the stock
  would stay reserved for an order nobody is working); cancelling releases them.
- The work-in-progress account is not used while an MO is open — the allocated
  stock stays in its raw-material account until completion, which keeps total
  stock right at any month-end.
- **An order reads as Input / Output tabs** (2026-09-27, both the guided
  Process MO drawer and the row-click detail drawer — shared `MoTabs` /
  `InputPanel` / `OutputPanel` in `components/mo-console.tsx`, so they can't
  drift). Input = one card per material (expected qty); a card opens its lots
  as cards (available, planned = FEFO share, actual). **Actual is counted in
  any unit the lot came in** — `consumptionUnits` (`lib/inventory/order-options.ts`)
  offers base UoM + the lot's OWN supplier's packs (scoped like `orderOptions`:
  another vendor's "bag" is a different size) + our item-SKU packs, and the
  client sends `entered × perUnit` in BASE units, so the server and
  `lot_allocations` never see a pack unit. Lots show read-only before In Progress.
  **Output is the same shape**: a card per output pack (expected / actual);
  opening one captures what was ACTUALLY produced, in the pack, the SKU's
  higher levels (shrink, carton) or the base unit — `outputCaptureUnits`,
  anchored on the MO's own `unit_content` (not the SKU's `innerUnitPackSize`,
  which may be blank), so everything converts to PACKS. The capture is drawer
  state only: it pre-fills Complete production's "good packs" and posts
  nothing itself; a posted run clears it.
  **Lot selection has two saves**, because an order is often completed over
  several runs: *Save for later* only reserves (allocation, nothing posts);
  *Save & complete a run* saves, then opens completion preset to consume
  EXACTLY what is allocated (not the server's pro-rata partial default) —
  the order stays In Progress unless every output is done. `runBlocker` says
  which material still has no lots instead of opening a drawer that can only
  fail. Both drawers set the order and its allocations in one state update,
  so the run never opens on pre-save allocations.

### Stock is issued from lots or not at all (2026-09-25)

`planIssue` REFUSES a shortage (`refuseShortfall`) for every caller — sale,
shipment, build, job work, transfer. It used to fill the gap with a lot-less
pick costed at `apItems.unitCost`, so stock could leave that never existed and
the GL drifted from stock with nothing to show where. The error names what is
available and how much is allocated to MOs. Exact-picks mode still returns a
shortfall for its caller to word. Quick Build now consumes the lots AND
quantities the user picked (it used to keep only the lot ids and refill them
FIFO). Guarded in `tests/architecture.test.ts`.

### MOs on BOMs without output packs; BOM line units (2026-09-25)

- **A BOM with no output packs** (all of AM's — the shape the standalone
  "Build" console produced before its removal, see below) can now be planned
  as an MO: it produces the item's BASE unit, stored as an MO output
  with a null SKU and unit content 1. `mo-completion.ts` keys outputs with
  `K(skuId)` ("" for base) and writes null back; void handles it too.
- **BOM line units are converted when the line is saved**
  (`/api/inventory/bom-lines`): a line entered in another unit of the same kind
  is converted to the item's base unit (500 g of a kg item → 0.5 kg); a unit
  that can't be converted (litres of a kg item) is refused. Every consumer reads
  base units, so this closes the "2 cones read as 2 kg" gap. No existing line in
  production used a non-base unit.

### "Build" was removed — a Manufacturing Order is the only way to produce stock (2026-09-27)

Product owner's call: an ad-hoc production run against a BOM (`/supply-chain/build`,
`components/production-console.tsx`, `lib/inventory/production.ts`'s
`buildProduction`/`buildProductionMulti`) sat alongside the Manufacturing Order
lifecycle as a second, lighter way to produce stock — no schedule, no lot
allocation, no labour/overhead, post immediately. Kept for the same reason a
small operation doesn't want the ceremony of Draft → Scheduled → Released
before recording "I made 50 units today." Decided that convenience wasn't
worth two production-posting engines: removed rather than kept as a shortcut.

- **What actually left**: the nav entry, the Create-menu entry, the
  `/supply-chain/build` page/console, the POST handler on
  `/api/inventory/production` (creation), `lib/inventory/production.ts`
  itself, and the `"production_build"`/`"production_build_multi"` approval
  resume cases. Mobile's ENTIRE "Production" department item goes with it —
  it was built on this same ad-hoc engine (`postProduction` →
  `/api/inventory/production`), not on Manufacturing Orders, which mobile
  never supported at all. Scheduling one needs lot allocation and a status
  board a phone screen has no room for, so mobile's floor workflows are
  Receiving and Shipping only until it gets a real production workflow.
- **What did NOT move an inch, because it's shared infrastructure the MO
  lifecycle depends on, not "Build" ephemera**: the `production_runs`/
  `production_consumptions`/`production_outputs` tables (`mo-completion.ts`
  writes them directly — it never called `buildProduction`, despite an old
  comment in `manufacturing-orders.ts` implying otherwise, now fixed), the
  `"Production"` `BUILD-` numbering series, `lib/inventory/void.ts`'s
  `voidProductionRun` (handles both an MO-linked run and a pre-0099 build the
  same function always did), `lib/inventory/genealogy.ts`'s lot-trace reports,
  `lib/inventory/references.ts`'s delete-blocking count, and the
  `"production_build"` approval entity type — `mo-completion.ts` still checks
  its configured threshold directly (`requiresApproval(orgId,
  "production_build", …)`), so an org's existing threshold amount survives
  the removal unchanged; only `"production_build_multi"` (confirmed zero rows
  ever, in production) was removed outright.
- **Voiding a completed MO's run moved from the (now-gone) Build console into
  the MO's own detail drawer** — `components/mo-console.tsx`'s "Built ✓" line
  is now a real button calling the same `DELETE /api/inventory/production/
  [id]` route unchanged; `voidProductionRun` doesn't care whether the run it's
  voiding came from a build or a completion.
- Checked before removing anything: production had exactly 4 `production_runs`
  (all pre-MO, `moId` null) and one resolved (`Rejected`, not pending)
  `production_build` approval row — nothing pending would have been stranded.

### Can be sold / can be purchased, per item (2026-09-25, 0101)

`ap_items.can_be_sold` / `can_be_purchased` are NULLABLE: null = the item
kind's own flag (`itemCanBeSold` / `itemCanBePurchased` in item-kinds.ts), so
every item made before them behaves exactly as before and nothing was
back-filled. New items get the spec's defaults (`defaultTradeFlags`: RM bought
not sold, WIP neither, FP sold not bought, trading / non-inventory / service
both), switchable per item — which is how the old "RM sold as surplus"
decision survives. Enforced: purchase documents (via the sourcing check),
Invoice / Sales receipt, Shipment, Sales Order. Credit notes and returns are
exempt — taking back what was sold must always work. `purchase_tax_rate_id` is
the default PURCHASE tax (the form uses it on the purchase side);
`tax_rate_id` stays the sales tax. The item form shows prices, tax fields and
the Suppliers toggle only for the directions the item is switched on for.

### Stock counts and write-downs (2026-09-25)

`lib/inventory/adjustments.ts`, Supply Chain → Inventory → Stock Adjustments.
A COUNT sets a lot to what was counted; the difference moves at that lot's cost
(loss issued out, gain put back in) against Inventory adjustments, and stock
with no lot becomes a new lot at a stated cost. A count may not go below what
MOs have allocated from the lot. A WRITE-DOWN lowers ONE lot's unit cost with a
reason (NRV / Expiry / Damage / Recall / Other) against Inventory write-downs;
a write-up is refused. Both are one entry (ADJ- series, sourceType StockCount /
WriteDown) and voidable exactly (`voidStockAdjustment`). Verified end to end on
the dev branch, including void.

### Returns and invoice price differences (2026-09-25)

- **"Goods returned" is a document-level switch** on Credit note, Refund receipt
  and Vendor credit (`PostDocInput.goodsReturned`, a checkbox on the form).
  Unticked = a price credit: no stock moves. A vendor credit on a stocked item
  then goes to Purchase price variance, never to the inventory account (it
  used to credit inventory with no lot behind it).
- **Customer return (P-14)** goes back into the lots it was SOLD to that
  customer from — invoices and shipments, most recent first, net of earlier
  returns (`planCustomerReturn`) — at each lot's current cost, reversing cost of
  sale. Returning more than was sold through lots is refused.
- **Supplier return** leaves the lots THAT supplier supplied, at lot cost; the
  gap between the credit's amount and that cost goes to purchase price variance,
  so the stock account moves by exactly the lot cost.
- **Invoice price ≠ receipt price (P-03)**: `billFromReceipts` takes an invoice
  price per receipt line (the bill drawer's "Invoice prices" column). GR/IR still
  clears at the receipt's value; the difference is its own line to purchase price
  variance, and the share on stock still in the lot (remaining ÷ original) moves
  into the lot's cost via `revalueLot` — an internal `postDocument` option, never
  read from a request body, because it posts to a control account.
- **Bills from receipts are in the receipts' currency, at their rate (P-02).**
  Before, no currency was passed, so a foreign-currency receipt could not be
  billed at all. Receipts in different currencies or rates must be billed
  separately. The FX difference belongs to the payment. (A cent of rounding can
  remain on GR/IR for a foreign receipt: its home value is converted to the bill
  currency and back.)
- `reverseInventoryByEntry` now undoes a stock INCREASE into an existing lot
  (a return, a count gain — refused if since issued) and a revaluation (the unit
  cost steps back), so deleting or editing such a document is clean.
- Bill/Expense lines may be negative (posted as a credit), for a discount or an
  invoice below the receipt price.
- Verified end to end on the dev branch: return into the same lot with cost of
  sale reversed; over-return refused; price credit moves nothing; supplier
  return with 2.00 to PPV; bill at 5 against a receipt at 4 with 40% of the lot
  used → 4 to PPV, 6 into stock, lot cost 4 → 5; deleting the bill restores 4.

### Completion runs, labour & overhead, yield (2026-09-24, 0099)

- **Each completion is its own run and its own entry**
  (`lib/inventory/mo-completion.ts`). A run reports good packs, a rejected
  quantity, the lots it used (out of the order's allocations only) and hours per
  operation — every field defaults ("the rest of the order, everything
  allocated", hours in proportion). A partial run leaves the order In Progress
  with its allocations reduced; a FINAL run releases whatever is still
  allocated, which is how unused material goes back to stock — no entry, it
  never left. `?preview=1` returns the server's own costing of exactly that
  input, and the drawer shows it before posting.
- **The entry**: Cr components (exact lots) → Dr WIP; Dr WIP / Cr Labour
  absorbed + Overhead absorbed; Dr output stock / Cr WIP; Dr Scrap & yield loss
  / Cr WIP. WIP nets to zero on every run. Order accounts come from the OUTPUT
  item's group.
- **Rates live on WORK CENTRES** (labour + overhead per hour, Supply Chain →
  Manufacturing → Work Centres), **time on the BOM's OPERATIONS** (hours per
  batch). Not on the item: one item on two lines costs differently, and a wage
  change is one edit. The MO copies operations WITH the rates when planned, so a
  later rate change never re-costs an order in flight.
- **Yield** (`lib/inventory/mo-costing.ts`, pure, 9 tests): with expected yield
  y, a run of G good + R rejected may lose (G+R)(1−y) normally — absorbed into
  the good units. Rejects above that are abnormal and go to Scrap & yield loss
  at the SAME unit cost, so good units carry the normal loss and never the
  abnormal. No yield on the BOM = 100% (every reject is abnormal). Packaging is
  outside the yield: a pack holds only good product.
- **The MO's copy now holds everything a completion reads**: materials per item
  and per pack (`mo_materials.for_sku_id`), operations with rates, each pack's
  base content (`mo_outputs.unit_content`) and the yield — nothing at completion
  reads the live BOM.
- **Void** of a completion run takes its packs back off the order and reopens it
  In Progress; the consumed lots return to stock but are NOT re-allocated —
  production picks them again, knowingly.
- Verified end to end on the vercel-dev branch (migrated to 0099 for it):
  allocate → partial run with rejects → final run → void both, WIP zero after
  each step, every entry balanced. The E2E-prefixed fixture items remain there.

## Supplier sourcing — who may supply an item (2026-09-21)

Two objects, deliberately apart. Every mature system splits them the same way
(SAP purchasing info record vs source list; Oracle supplier-item attributes vs
ASL status; NetSuite item-vendor sublist; Odoo `product.supplierinfo`) and
collapsing them is the mistake this design exists to avoid:

- **`item_supplier_skus` is COMMERCIAL** — what this vendor charges, in what
  unit, in what packs, how long they take. **Never restrictive by itself.**
- **`ap_items.sourcing_policy` is AUTHORISATION** — `restricted` (default: only
  linked suppliers) or `open` (anyone, base UoM, **no pack configuration**).

**`open` cannot live on a link row.** Such a row would carry the `supplier_id`
it is simultaneously claiming not to have. It is a property of the ITEM — where
SAP also puts it. The UI still renders the toggle at the head of the item's
Suppliers panel, because that is where the question is asked.

- **Pack configuration is withheld from `open` items, not merely unused.** A
  pack describes one *named* vendor's packaging; an open item has no vendor to
  name. `allowsPackConfiguration` is always the inverse of `allowsAnySupplier`
  and `tests/sourcing.test.ts` pins that pairing — nothing may re-derive it.
- **`open` and "no link yet" are different facts.** `open` = anyone may supply
  it. A missing link on a `restricted` item = the decision has not been
  recorded. Don't collapse them; the error message says how to record it rather
  than only refusing.
- **Enforced on `PurchaseOrder`, `Bill` and `Expense` — every document that
  ACQUIRES goods, not just the PO.** A Bill with a tracked item posts Dr
  Inventory and creates FIFO lots with no PO anywhere, so a PO-only rule is
  advisory: the first person in a hurry posts a Bill instead.
  - **`VendorCredit` is exempt** — a *return*, not a purchase; blocking it
    strands a legitimate return once a link is tidied away.
  - **Job work is exempt** — material sent to a knitter was never bought from
    them.
  - **Goods receipts are exempt, deliberately.** The goods are physically on
    the dock; refusing to record stock that exists is the same failure the
    unlocated-stock rule already rejects ("drift is better than refusing to let
    physical stock move"). `billFromReceipts` is naturally exempt too — its
    lines are GR/IR clearing lines with `itemId: null`, so nothing is stranded.
  - **Payables' own `purchase_orders`/`purchase_order_lines` (the
    `/payables/purchase-orders` screen — see the duplication note above) is
    exempt too, but for a different reason: it acquires nothing locally. Its
    only outlet is `lib/po-push.ts`, which pushes a header+lines straight to
    QuickBooks/Xero — nothing converts it to a local Bill or receipt, no
    lot/movement/journal-entry is ever created from it, and `ap_bills.
    purchase_order_id` is never written by any code path. Its `item_id`
    column is also the wrong shape for the check: it holds the PROVIDER's
    item id (QBO `ItemRef.value` / Xero `ItemCode`), not `ap_items.id`, so
    wiring the check in naively would 500 every item line
    (`findSourcingViolations` does `inArray(apItems.id, itemIds)` against a
    uuid column fed a QBO/Xero string). A Bill raised later for the same
    goods — by hand, or from a Bill created inside QuickBooks/Xero off the
    pushed PO — IS checked: a hand-raised Bill goes through `postDocument`
    like any other, and a provider-mirrored Bill is never posted at all (see
    "one path per document type" below), so neither one is this exemption
    quietly reappearing under another name. The exemption lasts only while
    that premise does — the moment this path starts reaching a posting or
    stock engine, or gains a second reader, it needs re-examining, not just
    re-documenting. `tests/architecture.test.ts` asserts the premise itself
    (the files named here still exist, still import no posting/stock engine,
    still reference no posting/bridge table, and `purchase_order_lines` still
    has no other reader), so it fails the moment any of that stops holding.
- **`lib/inventory/sourcing.ts` (pure, client-safe) vs
  `lib/inventory/sourcing-server.ts` (imports `db`)** — same split, and same
  reason, as `lib/modules.ts` / `lib/modules-server.ts`. Guarded in
  `tests/architecture.test.ts`, along with both posting paths calling the check
  and the check running BEFORE any line is built. Proven to fail on a real
  regression.
- **The form's narrowed picker is help, not the control.** It can be bypassed
  by a direct API call, the mobile client, or its own "Show all items" escape.
  The client-side check exists only so the buyer hears it before pressing Post.
- **Prices are quoted per ONE SUPPLIER UoM**, matching the vendor's own price
  list — a record you can't check against the price list is one nobody
  maintains. A line charges per *order* unit, which varies by pack level, so
  the two reconcile through the base unit: `price/base = unit_price ÷
  base-units-per-supplier-unit`, then `rate = price/base × units_per_order_unit`.
  Every level derives from one figure, so `rate × qty` is the same money
  whichever unit was ordered in — separately rounded pack prices would drift and
  GR/IR would stop netting off. `numeric(18,6)`, because 100 over 3 kg doesn't
  divide evenly.
- **A supplier price is only defaulted when its currency matches the
  document's.** Defaulting across a currency boundary silently misstates a line.
- **Existing items were linked from purchase history, not left blocked**
  (migration `0090`, 2026-09-22). Production had 249 tracked items and one
  link, so `restricted` alone would have refused every purchase those orgs
  already make. `0090` links each item to every supplier the system shows it
  was bought from (purchase lots, goods receipts, trade-doc POs, Payables POs,
  and synced + native bills — `ap_bill_lines.item_id` is the PROVIDER's id,
  mapped via `external_id` for QBO and `code` for Xero, keyed on
  `qbo_id`/`xero_id`, never `source`). Links are item + supplier only, with no
  invented UoM or price. **An item with no purchase history gets nothing — by
  design**: the user links the supplier before the first PO. Don't "fix" that
  by opening such items up.
- **A price is quoted AT A LEVEL, in the SUPPLIER's currency** (migration
  `0092`). `quoted_price` + `price_basis` (`unit | inner | outer`) hold the
  price exactly as quoted — "300 per 30-litre bottle" — and `unit_price` is
  its per-supplier-UoM equivalent, derived on every save. The quote is KEPT,
  not just converted, because conversion is lossy: 100 per 3-litre bottle is
  33.333333/litre at 6dp, which multiplies back to 99.999999. PO pricing
  (`basePriceOf` in `lib/inventory/sourcing.ts`, used by `orderOptions`) works
  from the quote at its own level, so ordering at the quoted level returns the
  quote exactly and ordering by the litre is the same figure divided down.
  `tests/price-basis.test.ts` pins it. A link's `currency` is always its
  supplier's, set server-side — never the form's; the drawer shows it
  read-only. **A supplier's currency is set once**: `PATCH
  /api/payables/suppliers/[id]` refuses to change a non-empty one (every
  document and link price is in it; changing it restates them all without
  converting a figure). `""` = not set yet, and may still be set.
- **Purchase Order and Bill lines are split into ITEMS and ACCOUNTS**
  (`SPLIT_TYPES` in `components/new-document-form.tsx`; every other document
  keeps the single mixed table). An item line picks the supplier's SKU, shows
  its pack configuration, and takes Qty as [number | unit] and Rate as
  [number | per-unit] — the two units may differ ("5 cartons at 2.00 per m").
  `rate` stays per ORDER unit, derived by `ratePerOrderUnit`, so qty × rate =
  amount for every reader downstream; the entered price and its unit are kept
  (`price_input`, `price_level`, `units_per_price_unit` on trade lines, 0094;
  in `sourcePayload` for a Bill) so a reopened document shows what was typed.
  The SKU's saved price fills in at the level it was quoted.
- **A Bill line's quantity is converted to BASE units before it becomes
  stock** (`baseQtyOfLine`, used by `postDocument`'s inventory plan). Before
  this, posting took qty as-is, so a Bill of "5 cartons" of 600 m would have
  received 5 m at 600× the cost per metre. The edit loader must bring
  `unitsPerOrderUnit` back with each line, or a reopened pack-level Bill would
  re-post in base units. PO `ordered_base_qty` was also rounded to 2dp
  (`round2`) — now `roundQty`, like every quantity.
- **Item names are unique per org, case- and space-insensitive**
  (`lib/inventory/item-name.ts`), checked on create, rename and the Accounting
  quick-add. App-level, not an index: existing duplicates may already be in
  the data and an index would fail to build against them.
- `is_preferred` is one-per-item via a **partial unique index**, not application
  logic — two concurrent saves can't both win and neon-http has no transaction
  to hold. Same reasoning as 0087's default-location race.
- **`apItems.unitCost`/`unitPrice` are still `real()`** — 4-byte floats holding
  money, now sitting beside a `numeric(18,6)` supplier price. Known, flagged,
  not yet fixed: changing them flips the Drizzle type from `number` to `string`
  and ripples through every consumer, so it wants its own commit.

## Barcodes & GS1 — the foundation for labels and scanning (2026-09-22)

Groundwork for printing GS1-128 labels and, later, filling receiving in from a
mobile-camera scan. Nothing prints or scans yet; the data model and the rules
are what this lays down.

- **`item_identifiers` (migration `0091`) holds every barcode, one row per
  code** — not columns on the SKU tables, because the one question a scanner
  asks is "what is THIS code?", and that must be ONE indexed lookup
  (`item_identifiers_code_idx`). Owner = a sales SKU (`item_sku_id`), a
  supplier link (`supplier_sku_id`), or neither (the item's base unit). Pack
  level `unit | inner | addl_inner | outer`, matching the levels the two SKU
  tables already describe. A pallet is not a level: it is a logistic unit,
  identified per shipment by an SSCC (AI 00), not a trade item with a GTIN.
- **GTINs are stored normalised to 14 digits** (`lib/gs1.ts`
  `normaliseGtin`), so an EAN-13 and the same number scanned as GTIN-14 match.
  Non-GS1 barcodes are scheme `OTHER`, kept as entered.
- **`classifyBarcode` (`lib/inventory/identifiers.ts`) is the one rule**, used
  by every field and the API: anything GTIN-SHAPED (all digits, 8/12/13/14)
  must pass its check digit or it is REFUSED — never quietly filed as OTHER,
  where a typo would silently never match the real box.
- **Uniqueness is per OWNER, deliberately not per org.** A GTIN is the
  manufacturer's, not the distributor's: the same yarn bought from two
  suppliers carries one GTIN on both links. The hard rule — one code never
  points at two different ITEMS — is enforced in
  `lib/inventory/identifiers-server.ts` (`prepareIdentifiers`), and a scan will
  be disambiguated by the supplier on the receipt. Every write goes through
  `prepareIdentifiers` (validate, no writes) then `writeIdentifiers` —
  neon-http has no transactions, so check everything first.
- **Supplier batch ≠ our lot number.** `inventory_lots.lot_no` is ours and
  unique org-wide (traceability depends on it). The supplier's batch used to
  be typed straight into it, so two suppliers both printing "2401" collided and
  the second receipt failed — scanning would make that routine. It now has its
  own column, `supplier_batch_no` (AI 10, not unique, indexed), beside
  `production_date` (AI 11), `best_before_date` (AI 15) and the existing
  `expiry_date` (AI 17). Captured on the Receiving console.
- **`lib/gs1.ts` is pure and shared** (web, server, mobile): GTIN check digit,
  GS1-128 element-string parse (raw with GS separators and symbology prefix,
  or the human-readable "(01)…(17)…" form) and build (fixed-length AIs first,
  GS only between variable ones). It REPORTS an unknown AI instead of guessing,
  because mis-splitting one field corrupts every field after it. Dates are
  read literally (a date is a date) with GS1's century window and DD=00 =
  month end. `tests/gs1.test.ts` uses GS1's own reference numbers and pins the
  build → parse round trip.
- **SKUs and supplier links are now editable** (PATCH on
  `/api/inventory/skus` and `/api/inventory/supplier-skus`). Once documents
  use one, the fields that decide QUANTITY freeze (unit, pack sizes,
  conversion factor) because they already decided how much stock those lines
  became; names, codes, price, lead time and barcodes stay editable. A link's
  supplier never changes — it is the link's identity.
- `item_skus.upc` was carried into `item_identifiers` by 0091 (valid GTIN →
  GTIN, anything else → OTHER) and is no longer read or written. Drop it in a
  later migration.
- **Next, not built:** label printing from a lot (GTIN + batch + expiry via
  `buildGs1`), SSCC for pallets/shipments, GLNs on parties and locations, a
  GS1 company prefix on the org to allocate GTINs for our own finished
  products, serial numbers (per-unit tracking is its own feature), and the
  mobile scan → `parseGs1` → identifier lookup → receiving line.

## Chart of Accounts wiring — a real, latent Xero misclassification bug (2026-10-21)

Prompted by: "no active users on native accounting yet, the one paying client
is Receivables + QBO" — the point being that right now is the cheapest moment
to audit the Chart-of-Accounts → financial-statement wiring, before anyone
depends on its current (wrong, in one place) behaviour. This is NOT a
hypothetical IFRS-nicety finding — it's a concrete bug in a translation table,
confirmed against Xero's own documented `AccountType` enum and a read-only
production scan.

- **The bug**: `lib/xero-ap-sync.ts`'s `xeroAccountType()` mapped the key
  `PAYGLIAB` to `"Other Current Liability"`. **`PAYGLIAB` was never a real
  Xero `AccountType` value** — Xero's actual enum uses `PAYGLIABILITY` (and a
  separate bare `PAYG` in some API responses). The key could never match a
  real account, so any AU/NZ org's PAYG withholding-tax liability fell
  through to `map[acc.Type] ?? acc.Type`, storing the raw, unrecognized
  string `"PAYGLIABILITY"` as the account's `type`. `SUPERANNUATIONLIABILITY`
  (pension liability, the counterpart to the already-mapped
  `SUPERANNUATIONEXPENSE`) was missing from the map entirely — same failure.
- **What that did downstream**: `lib/accounting/financials.ts`'s `place()`
  couldn't find either unrecognized string in `account-types.ts`'s 15-type
  taxonomy, and its own fallback defaulted to **"Current Assets, debit-
  normal"** — a payroll/pension LIABILITY silently shown as an ASSET on the
  Balance Sheet, with inverted sign, in the wrong statement section.
- **Verified NOT currently live**: a read-only scan of all 898 production
  `accounts` rows (`scripts/_scan_unrecognized_account_types.ts`) found zero
  rows with an unrecognized `type` — no org synced so far happens to carry a
  PAYG or superannuation liability account. Latent, not active; fixed now
  while it costs nothing to fix.
- **Fixed at the root**: the map now has `PAYGLIABILITY`, `PAYG`, and
  `SUPERANNUATIONLIABILITY`, all → `"Other Current Liability"`.
- **Fixed the symptom too, for next time**: `place()`'s fallback branch now
  `console.error`s when BOTH `type` and `classification` are unrecognized,
  instead of silently returning the same guess it always did. The guess
  itself is unchanged (still has to return *something* so report generation
  doesn't crash on one bad account) — what changed is that this class of gap
  can no longer go unnoticed. `tests/financials-place.test.ts` pins that the
  15 canonical types and a recognized `classification` alone never log, and
  that an unrecognized combination always does.
- **QBO side checked too, and is clean**: `lib/qbo-ap-sync.ts` passes QBO's
  `AccountType` straight through with no translation map — and QBO's
  documented `AccountType` enum has exactly the 15 values
  `account-types.ts` models (`account-types.ts` is explicitly built on QBO's
  vocabulary), so there's no equivalent typo risk on that side.
- **What this does NOT fix** (separate, larger conversation, see the earlier
  "IFRS basis" discussion above this section): no Other Comprehensive Income
  concept, no Statement of Changes in Equity, no first-class Provisions line.
  Those are real IFRS-completeness gaps, not wiring bugs — nothing is
  currently miswired because of them, there's just no home for those items
  yet if/when a native IFRS preparer needs one.
- **A second, independent instance of the same bug class, found by actually
  running all three statements against every production org** (not just unit
  tests): `lib/accounting/analysis.ts`'s `cashFlow()` decided "is this
  account's balance change part of net income?" by reading the stored
  `classification` **column** directly — a different, narrower check than
  `place()`'s type-first resolution. A real production account (EDC London,
  "Export Sales", `type="Income"`, `classification=null` — correctly synced
  type, stale/never-populated classification column) was therefore excluded
  from net income and had its balance movement leak into the **Financing**
  bucket of the Cash Flow statement instead, even though P&L/Balance Sheet
  classified the same account correctly via `place()`. Fixed by having
  `cashFlow()` resolve classification the same way — `classificationForType(m.type)
  ?? m.classification` — so type is authoritative everywhere, not just in
  `place()`. Pinned in `tests/analysis-cashflow.test.ts`.
- **Actually verified, not just fixed**: `scripts/_verify_statements.ts`
  (read-only) runs `profitAndLoss`/`balanceSheet`/`cashFlow` for every real
  org against production and checks `balanced`/`reconciles` plus whether any
  account logs an unrecognized-type warning. Before the `cashFlow` fix above,
  it caught the EDC London case live. After both fixes: **all 7 production
  orgs — ACC, EDC, Aberny, MSQ, Test Organisation, EDC London, Foodready.ai —
  show P&L ok, Balance Sheet balanced, Cash Flow reconciles, and zero
  unrecognized-type warnings.** This is the concrete answer to "are P&L,
  Balance Sheet and Cash Flow good now": yes, confirmed against real data,
  not asserted from reading the code.

## IFRS structural gaps — OCI, Statement of Changes in Equity, Provisions (2026-10-21)

Built at the client's explicit request, after the Chart of Accounts wiring
audit above: "no active users on native accounting yet" was the stated
reason it's cheap to build this now rather than later. These are presentation
additions on top of the existing 15-type taxonomy, not a redesign — every
existing account's GL placement (`place()`'s `statement`/`section`/`normal`)
is byte-identical before and after; only how a NATIVE org's own statements
choose to PRESENT certain accounts changes.

- **The design choice**: classify by `accounts.subtype` string, not a new
  schema column or a 16th top-level AccountType. `subtype` is already a free
  `varchar(64)` with no constraint (same pattern `taxLiability()` already uses
  for `salesTaxPayable`), so this needed **zero migration** and changes
  nothing about QBO/Xero sync compatibility — `ACCOUNT_TYPE_NAMES` (the 15
  canonical `type` strings) is completely untouched; only the `subtypes`
  arrays under Equity/Long Term Liability/Other Current Liability gained new
  entries. `lib/accounting/ifrs.ts` (new, pure, no `db` import — same split as
  `account-roles.ts`/`modules.ts`) is the one place that recognizes these
  subtype strings: `isOciReserve`, `isOtherReserve`, `isEquityDistribution`,
  `isShareCapital`, `isRetainedEarningsAccount`, `isProvision`, and
  `equityCategory()` (the SOCE row a subtype belongs to, defaulting to
  `shareCapital` for anything unrecognized — same "must land somewhere" rule
  `place()` follows for GL placement).
- **New subtypes** (`account-types.ts`, additive only): Equity gained `Share
  Premium`, `Revaluation Surplus`, `Foreign Currency Translation Reserve`,
  `Fair Value Reserve`, `General Reserve`, `Dividends Paid`. Both `Long Term
  Liability` and `Other Current Liability` gained `Provisions` (IAS 37 wants
  both current and non-current shown).
- **Provisions (IAS 37)**: `balanceSheet()` now peels `Provisions`-subtype
  accounts out of ordinary Non-current/Current Liabilities into their own
  `provisions: { nonCurrent, current, total }` line — already folded into
  `liabilities.total`/`totalEquityAndLiabilities` so a caller that only reads
  `liabilities` (the existing report page, before this change) still sees a
  balanced total; it's purely a more granular additional view. The `pred`
  parameter added to `balanceSheet()`'s internal `bySection()` helper is
  shared by both the "exclude provisions" and "only provisions" filters, so
  they can't silently drift into double-counting or dropping an account.
- **`lib/accounting/financials.ts`'s `comprehensiveIncome(orgIds, from, to)`**
  (new) wraps `profitAndLoss()` and adds an `oci: { lines, total }` section —
  the period movement on `isOciReserve`-subtype equity accounts, read via the
  same `natural()` credit-positive direction every other equity line uses —
  plus `totalComprehensiveIncome = netProfit + ociTotal`. Nothing currently
  posts to a revaluation/translation/fair-value account (no such posting path
  exists yet), so on every org today this is a correct zero OCI section added
  on top of an otherwise-unchanged P&L.
- **`statementOfChangesInEquity(orgIds, from, to)`** (new): for the period,
  shows each of four categories (Share capital & premium / Retained earnings
  / Other reserves / Distributions) as opening → movement → closing. Profit
  for the period rolls into Retained earnings' movement — there is still no
  period-close journal entry that actually moves P&L into a Retained Earnings
  account (same live-computed approach `balanceSheet()`'s own "Profit for the
  period" line already uses, documented at the top of this file), so this
  computes it the same way rather than inventing a second method that could
  disagree. `plNet()` (the P&L-net-movement helper) was extracted from inside
  `balanceSheet()` to module scope specifically so both functions compute
  "what counts as profit" identically — it was a local closure before this.
- **Wired through, not just built**: `GET /api/financials?statement=
  comprehensive-income|changes-in-equity` (new cases in the existing route,
  same `requireLedgerAuthority` gate as every other statement),
  `app/(app)/accounting/reports/[statement]/page.tsx` renders both (`isPL`
  generalized to `isPeriod` covering all three period-based statements;
  `BalanceSheet`'s render gained the two new Provisions sections), and the
  Reports hub (`app/(app)/accounting/reports/page.tsx`) lists both — a report
  that exists but isn't linked from anywhere is as good as not built.
  `lib/modules.ts`'s `ACCOUNTING_REPORTS` list gained the two new slugs —
  `tests/module-gating.test.ts`'s reverse-completeness check would otherwise
  flag both new pages as unowned, exactly as intended.
- **Actually verified against production, not just unit-tested**:
  `scripts/_verify_statements.ts` now also runs `comprehensiveIncome()` and
  `statementOfChangesInEquity()` for every real org and asserts the SOCE's
  closing total **ties exactly to `balanceSheet()`'s own `equity.total`** for
  the same org and date — a real cross-check between the new statement and
  the pre-existing engine, not just "it returned *a* number". Confirmed
  2026-10-21: all 7 production orgs show Comprehensive Income computing
  cleanly and Changes in Equity tying to the Balance Sheet exactly, with zero
  unrecognized-account-type warnings. `tests/ifrs.test.ts` pins the pure
  classifiers (including that every new subtype string is actually
  registered in `account-types.ts`, so the classifier can't quietly become
  dead code if a subtype name is ever renamed there without updating here).
- **Not built, deliberately out of scope for this pass**: a real
  revaluation/translation/fair-value POSTING path (nothing currently debits
  or credits an OCI reserve account — this pass builds the presentation
  layer and the classification rule, not a new transaction type), a
  period-close journal entry that actually moves P&L into Retained Earnings
  (both `balanceSheet()` and the new SOCE compute it live instead, by
  deliberate consistency with the existing design), and IFRS 9 reclassification
  rules (which OCI items eventually recycle through profit or loss on
  derecognition vs. never reclassify) — `comprehensiveIncome()`'s OCI section
  is presented as one undifferentiated total, not split by that distinction.

## Sales document refactor — Phase 3d (trimmed): inclusive pricing + TaxProvider (2026-10-21)

Scoped down from the original 3d (inclusive/exclusive toggle, rounding-mode
setting, reverse-charge PDF wording, tax-label localization, `TaxProvider`)
to just the toggle and the interface, by explicit choice at the time — this
session's cost had crossed into territory where shipping a smaller, fully
verified slice beat pushing through the whole remaining list. **Rounding-mode
setting, reverse-charge PDF wording and tax-label localization are still not
built.**

- **Inclusive/exclusive pricing, end to end**: `PostDocInput.pricing` (new,
  optional, defaults to `"exclusive"` — byte-identical to every document ever
  posted) flows into `withTax()`, which now backs the net out of a tax-
  inclusive line amount for BOTH the native (`taxCodeId`) and legacy flat
  (`taxRateId`) paths, using the same math so a document can mix the two
  without them disagreeing on what "inclusive" means. UI: a per-document
  toggle next to "Line items" in `new-document-form.tsx`.
- **A real bug caught and fixed in the same pass, not introduced by this
  phase**: the client-side totals preview (`new-document-form.tsx`'s `totals`
  useMemo) only ever read `l.taxRateId` — a line using Phase 3c's new native
  `taxCodeId` showed **zero tax in the live total** even though the server
  posted it correctly. Fixed by reusing `calcLineTax` client-side (it's pure
  and already safe to import) against a locally-resolved `TaxCodeRates` built
  from the already-fetched tax-codes/components lists — an approximation that
  ignores a component's effective-dating (reasonable for a document being
  composed today) while the server stays authoritative at post time.
- **`TaxProvider` interface** (`lib/accounting/tax-engine.ts`) — the seam
  spec section 4.3 asks for, so a US-sales-tax engine (Avalara/Stripe Tax/
  TaxJar) could be plugged in later without `documents.ts` caring which engine
  answered. **Not wired into posting** — `withTax()` still talks to
  `calcLineTax`/`resolveTaxCodes` directly. `createNativeTaxProvider()` wraps
  the existing engine in the interface shape, proving it's implementable and
  giving a reference to compare a future external adapter against.

## Sales document refactor — Phase 3c: admin UI + line picker (2026-10-21)

Builds the UI that actually makes Phase 3a/3b reachable: admin screens to
create tax agencies/components/codes, and a picker on sales document lines
that lets a native org choose a code (sending the `taxCodeId` field Phase 3b
added) alongside the existing legacy tax-rate picker.

- **`/accounting/tax-codes`** (`components/tax-codes.tsx`, new sidebar entry
  under Setup next to Tax Rates and Posting Groups) — three stacked sections:
  Agencies, Components, Codes. A synced (QuickBooks/Xero) org sees a notice
  and nothing else, same rule Posting Groups already follows. No remap/
  reclass flow like Posting Groups has — a tax code carries no balance of its
  own to strand, so delete is a straight refuse-if-referenced check.
- **`lib/accounting/tax-engine-server.ts`** gained the CRUD/listing functions
  (`listTaxSetup`, `createTaxAgency`, `createTaxComponent`, `createTaxCode`,
  `updateTaxCode`, the three `delete*` functions). Account-type validation
  reuses Phase 1's `accountTypeError`/`UNTRACKED_EXPENSE_TYPES`/
  `untrackedIncomeTypes` from `account-roles.ts` verbatim — a component's
  sales account is the same "Income/Other Income" rule an untracked item's
  income account already follows; its purchase account the same expense rule.
- **Dedicated routes, not the generic `/api/accounting/[entity]` CRUD** —
  `tax-agencies`, `tax-components`, `tax-codes` (+ `[id]`) under
  `app/api/accounting/`. The generic route is flat single-table CRUD; a tax
  code is a parent with an ordered child list (its components), which doesn't
  fit that shape — same reasoning that already gave Posting Groups its own
  routes rather than folding into the generic one.
- **The document-form picker** (`new-document-form.tsx`): one combined
  `<select>` per tax cell, `<optgroup>`-separated into "Tax codes" (native,
  only shown when the org isn't synced) and "Tax rates" (the existing flat
  list, labelled "(legacy)" once codes exist). The two are mutually
  exclusive per line — picking one clears the other — so a line is never
  ambiguous between them. No Zod schema strips the new `taxCodeId` field on
  either the create or edit route; both already pass the body through to
  `postDocument`/`updateDocument` unfiltered, so no route change was needed
  there.
- **Registered in `lib/modules.ts`** (`PAGE_OWNERS`/`API_OWNERS`, owner
  `"accounting"`) — `tests/module-gating.test.ts`'s reverse-completeness check
  caught these as unaccounted-for before this was added, exactly as it's
  meant to. It also caught a `new Date().toISOString().slice(0,10)` in the
  component form's date default — fixed to `localToday()` from `lib/format.ts`
  before it could become the next "a date is a date" bug this file already
  has two sections about.
- **Not done in 3c**: the inclusive/exclusive pricing toggle (still hardcoded
  `"exclusive"` in `withTax()`), the company-level rounding-mode setting
  (still hardcoded `"perLine"`), reverse-charge PDF wording, tax-label
  localization, and the `TaxProvider` interface — Phase 3d.

## Sales document refactor — Phase 3b: wired into posting (2026-10-21)

Wires Phase 3a's tax engine into `lib/accounting/documents.ts`'s posting path.
**Caught and fixed a real bug before it shipped**, which is as important to
record as the feature itself.

- **The bug**: the first version branched `withTax()` on `isSyncedOrg(orgId)`
  — "native org → new engine, synced org → old flat `apTaxRates` lookup
  unchanged." That's wrong, and the reason is the same fact Phase 3a's own
  investigation had already surfaced and should have been applied here:
  `apTaxRates` is ONE shared table used by **every** org, not a synced-only
  mirror — a native org has its own `source: 'native'` rows in it today, and
  every existing native-org Invoice/Bill's `taxRateId` points at one of them.
  Branching on chart-sync-status would have resolved those exact same ids
  against the brand-new, **empty** `tax_codes` table instead — silently
  zeroing the tax on every native org's invoices and bills the moment this
  shipped, with no error (an unrecognised id just resolves to nothing).
- **The fix**: the native engine is opt-in **per line**, through a new
  `taxCodeId` field on `DocLineInput`, never a chart-sync-status branch.
  `taxRateId` — what every existing document and every org uses today —
  keeps resolving through `apTaxRates` completely unconditionally. Nothing
  sends `taxCodeId` yet (no UI exists for it — that's Phase 3c), so this
  phase changes **zero** behaviour for any document that exists today or gets
  created before 3c ships. `tests/tax-engine-wiring.test.ts` pins this
  exact failure mode so it can't quietly come back.
- **`lib/accounting/tax-engine-server.ts`** (new) is the `db`-touching half —
  same split as `account-roles.ts`/`account-roles-server.ts`. Its
  `resolveTaxCodes(orgId, codeIds, asOf)` resolves a `tax_code`'s components
  effective on `asOf` (the DOCUMENT's date, never "today" — a backdated
  document must use the rate that applied then), falling back from a
  component's own sales/purchase account to its agency's liability account.
- **Posting**: `buildSalesPurchaseLines`'s four `if (taxTotal) lines.push({accountId: taxId!, ...})`
  call sites (Invoice/SalesReceipt, CreditNote/RefundReceipt, Bill/Expense,
  VendorCredit) are now one shared `pushTax(direction, label)` — when a
  line's tax resolved through `taxCodeId` and has a component breakdown, it
  posts **one journal line per resolved component's account**; otherwise
  (every document today) it falls through to the exact same single
  `taxId` control-account line as before. A resolved component with no
  account at all (neither its own, nor its agency's liability account) is
  refused by name rather than silently dropped or guessed.
- **Not done in 3b**: there's still no way to actually create a `tax_code` or
  pick one on a line — that UI, plus exposing the inclusive/exclusive toggle
  (pricing is hardcoded `"exclusive"` here, matching the old calc's existing
  behaviour exactly) and a company-level rounding-mode setting (hardcoded
  `"perLine"` here), are Phase 3c/3d.

## Sales document refactor — Phase 3a: native tax engine, schema + pure calc (2026-10-21)

Phase 3 is staged (it's by far the largest phase of the spec): **3a** schema +
pure calculation engine (this section) — **3b** wiring into
`lib/accounting/documents.ts`'s posting — **3c** UI (tax code picker,
inclusive/exclusive toggle, admin screens) — **3d** reverse-charge PDF
wording, tax-label localization, `TaxProvider` interface. Only 3a is done.
**Nothing from this section is wired into posting or the UI yet** — the
engine exists and is fully tested, but every document still posts through
the old flat `apTaxRates`/`withTax()` path exactly as before.

- **New tables, `apTaxRates` untouched**: `tax_agencies`, `tax_components`,
  `tax_codes`, `tax_code_components` (migration `0108_native_tax_engine`).
  `apTaxRates` is confirmed (not assumed) to be the live QBO/Xero sync mirror
  — `lib/qbo-ap-sync.ts`/`xero-ap-sync.ts` upsert into it directly, keyed on
  `(org_id, external_id, source)` — so it stays exactly as it is; a synced
  org's tax behaviour is completely unaffected by this refactor, matching the
  native-only scope already decided for the whole spec.
- **The model**: `tax_agencies` (who tax is remitted to + its liability
  account) → `tax_components` (one named, DATED rate — "IE Standard 23%" from
  2026-01-01 — with its own sales/purchase accounts; a rate change creates a
  NEW component row rather than editing one in place, so a historical
  document's tax is never restated) → `tax_codes` (what a user actually picks
  — "IE Standard 23%", "EU B2B Reverse Charge" — carrying a `treatment` and a
  `compound` flag) → `tax_code_components` (which components make up a code,
  in what order).
- **`lib/accounting/tax-engine.ts`** is the pure calculation half (client-safe,
  no `db` import — same split as `account-roles.ts`/`account-roles-server.ts`;
  the server-side resolver that picks which `tax_components` are effective for
  a code on a document's date doesn't exist yet, that's 3b).
  - **`compound` is the whole distinction** between India's CGST+SGST (both
    9% computed on the SAME net, `compound: false`) and a true cascading tax
    (each component computed on net PLUS every earlier component's amount,
    `compound: true`) — confirmed there was zero prior precedent for either in
    this codebase (grepped for CGST/SGST/compound/reverse_charge: nothing).
  - **`treatment` decides whether components charge anything.** `standard`/
    `reduced` post the computed amount; `zero_rated`/`exempt`/`out_of_scope`/
    `export`/`reverse_charge` zero it on the document but still expose a
    `notionalTotal` (what the components would have computed) for future
    self-assessment/reporting use — never posted, never shown as owed.
  - **Inclusive pricing backs the net out of a tax-inclusive gross** via the
    same multiplier used to compute tax forward (sum of rates for non-compound,
    product of `(1+rate/100)` per component for compound) — one function,
    both directions, so they can never compute a different combined rate.
  - **Two rounding modes**, `aggregateDocumentTax`'s `"perLine"` (sum each
    line's already-rounded tax) vs `"perDocument"` (sum every line's
    UNROUNDED amount per component first, round once) — the latter is the
    standard VAT-return convention and is the only one that doesn't lose a
    cent on many small same-rate lines; pinned by a test where three lines
    each round to 0 individually but correctly total 0.01 together.
- **Verified**: migration applied and `npm run db:verify`'d clean against the
  dev branch (zero drift on the four new tables; the 2 pre-existing failures
  and 32 warnings are the unrelated, already-documented legacy drift this file
  describes elsewhere). 25 new unit tests in `tests/tax-engine.test.ts` cover
  single-rate, compound, split/non-compound, both pricing modes, every
  treatment, and both rounding modes.

## Sales document refactor — Phase 2: item-only lines (2026-10-21)

Removes the Chart-of-Accounts line selector from **Invoice, Estimate,
SalesReceipt, CreditNote, RefundReceipt** and closes the `accountOverride`/
silent-fallback escape hatch for the four that post (Estimate is non-posting —
its own check is separate). SalesOrder and PurchaseOrder were already
item-only via `isOrderDoc`; Bill/Expense/VendorCredit keep their items/
accounts `SPLIT_TYPES` tab, untouched.

- **`components/new-document-form.tsx`**: a new `isItemOnlySales` flag
  (`["Invoice","Estimate","SalesReceipt","CreditNote","RefundReceipt"]`) feeds
  `showAccountCol` (now `false` whenever `isOrderDoc || isItemOnlySales`,
  removing the whole account cell AND its `accountOverride` "Change"/"Reset"
  buttons) and widens `showItemCol` so the Product/Service column — and its
  "+ Add new item…" option — shows even when the org has **zero** items yet,
  rather than falling back to an account column the way `isOrderDoc` still
  does for Sales/Purchase Orders. That fallback was deliberately NOT carried
  over here: the spec wants these five always item-driven, and the one
  pre-existing production document group that relied on a bare account line
  (see below) was accepted as a known, narrow exception rather than a reason
  to keep the escape hatch open for everyone.
- **`lib/accounting/documents.ts`**: `buildSalesPurchaseLines`'s `accountFor()`
  gained `ITEM_ONLY_SALES_TYPES = new Set(["Invoice","SalesReceipt",
  "CreditNote","RefundReceipt"])`. For these four: a line with no item is
  refused outright (no more "caller's account stands"), `accountOverride` is
  ignored even when an item IS present, and an item whose resolved income/
  expense account is still null (a pre-Phase-1 item nobody has re-saved) is
  refused by name rather than silently falling through to `l.accountId` or
  vanishing from the posted entry. `updateDocument` (edit) calls the exact
  same function as `postDocument` (create) — one implementation, so this
  closes the hole on both create and edit in one place.
- **`lib/accounting/trade-documents.ts`**: `createTradeDoc` gained an
  `if (kind === "Estimate")` block requiring every line to carry an `itemId`,
  mirroring the existing `SalesOrder` "can be sold" check right above it.
  Estimate still doesn't require a *resolved account* yet (same as Sales/
  Purchase Order) — nothing posts until conversion, which re-resolves the
  item's account fresh at that point.
- **Verified against production before shipping** (read-only query,
  `.env.production.vercel`): across every Invoice/SalesReceipt/CreditNote/
  RefundReceipt/Estimate line in the database, exactly **5 lines on 3
  Invoices, all at Foodready.ai**, have no `item_id` — a pure account line.
  Also confirmed **zero** lines anywhere have ever actually used
  `accountOverride: true` with an item present — the override escape hatch
  has never been exercised in production, so closing it has zero blast
  radius. The 3 Foodready.ai invoices become **un-resavable until an item is
  added to those 5 lines** — the same "surface the gap on next touch, don't
  silently carry it forward" precedent Phase 1 established for items missing
  their account mapping. They remain viewable; nothing about already-posted
  history changes.
- **Not done in Phase 2**: the native tax engine (agencies/components/
  compound codes/inclusive pricing/`TaxProvider`), the shared
  `SalesDocumentLines` component (the five types still share
  `new-document-form.tsx`'s single implementation, which is arguably already
  the "shared component" the spec asks for, just not factored into its own
  file), discount/header fields (billing/shipping address, tax registration
  no., place of supply), and richer per-document-type statuses. Those are
  later phases of the same spec.

## Sales document refactor — Phase 1: item account mapping completeness (2026-10-21)

Client spec: Invoices/Sales Orders/Estimates should be item-only (no Chart of
Accounts on sales lines), with posting derived entirely from each item's
account mapping. **Scope confirmed native-only** — QuickBooks/Xero-synced
orgs own their own tax/account mapping and their invoices are never posted
locally (see "One path per document type" above); this refactor cannot and
does not touch them. Phase 1 is the first of several phases; it closes the
gap that made the rest of the spec unsafe to build on.

- **The gap, exactly**: `prepareItemAccounting` (`lib/accounting/account-roles-server.ts`)
  has always resolved a TRACKED item's accounts through its posting group
  (RM/WIP/FP/TRADING — see the "Inventory Chart-of-Accounts mapping" section
  below), fully validated. For an UNTRACKED item (Service, Non-Inventory) it
  took a one-line early return: `incomeAccountId` was stored verbatim, with
  **zero presence check and zero account-type check** — a Service item could
  be saved with no income account at all, or with its income account pointed
  at a Bank account. `expenseAccountId` wasn't even routed through this
  function; it was written raw by both item API routes.
  This is exactly how `buildSalesPurchaseLines`'s `accountFor()`
  (`lib/accounting/documents.ts:188-207`) was already documented to behave —
  "falls back to the account the caller supplied" when an item has no account
  configured — a deliberate grandfather clause for items that predate this
  rule, not a safety net to keep leaning on for new ones.
- **Fixed**: `prepareItemAccounting`'s untracked branch now requires an income
  account when the item `canBeSold`, an expense account when it
  `canBePurchased`, and type-checks whichever is set — Income/Other Income for
  Service/Non-Inventory (never Bank/AR/AP/Tax), Expense/COGS/Other Expense on
  the purchase side. The check is shared with the tracked path's `roleAccountError`
  via a new `accountTypeError(label, allowedTypes, account)` in
  `lib/accounting/account-roles.ts` — same three mistakes (wrong type, header,
  inactive), same message shape, one implementation.
- **New item kind: Other Charge** (`lib/inventory/item-kinds.ts`) — freight,
  recharges, fees, deposits. Untracked, sellable, buyable, like Service/
  Non-Inventory, but its income side may ALSO be a liability account (a
  deposit held until earned) — `untrackedIncomeTypes(kind)` in
  `account-roles.ts` is the one place that distinction lives.
  `qboItemType()` maps it to legacy `"Non-Inventory"` — there's no fourth
  bucket in that field, and this is the closest untracked, non-service shape.
- **Enforced at both create and edit** (`app/api/inventory/items/route.ts`,
  `app/api/inventory/items/[id]/route.ts`), and the client-side drawers
  (`components/products-register.tsx`) check the same rule first, so the
  error lands next to the field instead of after a round trip. The edit
  route's `touchesAccounting` gate — already presence-based, already re-runs
  `prepareItemAccounting` on every save including unrelated ones, since the
  edit form always sends every accounting field — now also fires on
  `expenseAccountId`/`canBeSold`/`canBePurchased` changes, for the same
  reason. **This deliberately means an existing item missing its mapping gets
  blocked on its NEXT edit**, not just new items — the spec wants no
  unmapped item going forward, and surfacing the gap on touch is the chosen
  way to get there, not a side effect to work around.
- **Verified against production before shipping**: a read-only scan
  (`scripts/_scan_missing_item_accounts.ts`) found exactly one item that would
  have been newly blocked — the system-seeded **"Scrap & offcuts"**
  (`ensureScrapItem` in `account-roles-server.ts`), whose `canBePurchased` had
  never been set and so inherited Non-Inventory's `canBePurchased: true`
  default, even though nobody buys scrap and the item never had an expense
  account. Fixed at the source (the seeder now sets `canBeSold: true,
  canBePurchased: false` explicitly) and backfilled on the one existing
  production row (Foodready.ai) via `scripts/_backfill_scrap_item_flags.ts`.
  Re-scanning confirms zero items are blocked.
- **Not done in Phase 1, deliberately**: removing the Chart-of-Accounts column
  from Invoice/Estimate/SalesReceipt/CreditNote/RefundReceipt lines (those are
  still `lineMode: "both"` in `new-document-form.tsx` — only SalesOrder/
  PurchaseOrder are already item-only via `isOrderDoc`), killing the
  `accountOverride`/silent-fallback escape hatch in `accountFor()`, the native
  tax engine (agencies/components/compound codes/inclusive pricing), the
  shared `SalesDocumentLines` component, discount/header fields, and the
  richer per-document-type statuses. Those are later phases of the same spec.

## Item kinds — audit findings (2026-09-21)

`ITEM_KINDS` flags are load-bearing: posting picks asset vs expense from
`tracked`, production refuses a non-`producible` output, the Products register
decides which panels an item has, and purchasing refuses a non-`buyable` line.
A flag changed carelessly does not fail loudly. `tests/item-kinds.test.ts` pins
the invariants other modules already assume (producible/consumable ⇒ tracked,
lot-tracked ⇒ tracked, every kind acquirable somehow, every kind in
`ITEM_KIND_LIST`), each proven to fail on a real regression.

- **Work in Progress is the kind every branch forgets** — tracked, but neither
  bought nor sold. It opened the register to a completely blank panel, and the
  Phase 3 purchasing check told the buyer to "link it on the Suppliers panel",
  which WIP does not have and never will.
- **The register's expanded panel is now DERIVED from the flags**, with the
  explanation as the remainder, so it is exhaustive by construction. The old
  hand-written fallback (`!tracked && !buyable`) was satisfiable by **no kind at
  all** — both untracked kinds are buyable — so that text never once rendered.
  Don't reinstate the simpler-looking condition; a test keeps the evidence.
- **`PATCH /api/inventory/items/[id]` now mirrors POST's system-account
  fallback.** The edit drawer offers "Inventory Asset (system default)" as a
  blank option; without the fallback it wrote NULL, and the item then failed on
  every document with "no expense account set" — naming a field that kind does
  not even show. Evaluated against the kind the item *will* have, so a Service
  changed to a Raw Material lands with its accounts already correct.
- **`buyable` is enforced on purchase documents; `sellable` is deliberately
  NOT enforced on sales.** Buying a Work in Progress is incoherent — it is
  created by a build. Selling a Raw Material is merely unusual: scrap and waste
  sales are real, and textile orgs do them routinely. Enforce what is
  impossible, not what is uncommon.
- **Still unenforced server-side: `consumable`.** `producible` is checked, but
  only client-side, at BOM registration (`components/bom-register.tsx` filters
  which items can be picked as a BOM's output) — not by any poster. `buyable`
  is enforced server-side. Flagged rather than fixed — BOM lines are the place
  `consumable` would belong.

## Stock locations (Supply Chain completion, Phase 1, 2026-09-21)

Stock is location-aware. Until migration `0087`, `inventory_lots` and
`inventory_movements` carried NO location — `location_id` existed only on
`journal_lines`/`trade_document_lines`, where it is a GL *reporting dimension*,
not a place. A business with a raw store, a WIP floor and a finished-goods
warehouse could not say where anything was.

- **The lot stays the cost layer and the identity; location is a physical
  overlay.** `inventory_lot_locations` (lot → location → qty) records where a
  lot's remaining balance sits. Splitting lots per location was the alternative
  and was rejected: it multiplies lot codes, breaks the org-wide unique lot
  number that traceability depends on, and makes FIFO ordering ambiguous.
- **The invariant**: `inventory_lots.remaining_qty` = Σ its
  `inventory_lot_locations.qty`. "No rows" counts as zero, so a depleted lot is
  correctly consistent. Checked by `lib/accounting/reconcile.ts`
  (`lot_placement_balances`), alongside `placement_tenancy`, which proves no
  org's stock sits in another org's location.
- **`resolveLocationId()` in `lib/inventory/locations.ts` is the tenancy choke
  point.** Every stock-moving path resolves through it, so the "does this id
  belong to this org?" check lives in ONE place rather than in each caller —
  same principle as `fetchQboInvoicePayInfo` for pay links. A Postgres FK proves
  a location row exists, not whose it is. `tests/architecture.test.ts` enforces
  both that only `locations.ts` mutates the placement table and that every mover
  calls the resolver; both guards were proven to fail on a real violation.
- **FIFO is decided by LOT; location only narrows what is reachable inside a
  lot.** It never reorders the cost layers — that ordering is what makes cost
  deterministic. Within a lot, slices are taken in location-code order so a plan
  built twice picks the same way. `reachableSlices` is exported and unit-tested
  (`tests/stock-locations.test.ts`) because it is the whole rule.
- **Quarantine is never picked by FIFO.** `NON_ISSUABLE_TYPES` excludes it from
  unscoped picking; naming it explicitly is refused by
  `resolveLocationId({ forIssue: true })`. **A transfer deliberately does NOT
  pass `forIssue`** — moving stock OUT of Quarantine is the release step. Note
  the subtle trap the tests guard: the unlocated-gap calculation counts
  Quarantine as *placed*, because computing the gap from issuable placements
  only would report that stock as unlocated and FIFO would then draw it anyway,
  defeating the exclusion entirely.
- **Unlocated stock is drawn and flagged, never refused.** If a lot's placements
  don't cover its balance, the shortfall is issued with `locationId: null` and
  reported in `IssuePlan.unlocatedQty`. Drift is an integrity break the
  reconciliation reports — but refusing to let physical stock leave the building
  because a row is missing is a worse failure than the drift.
- **`commitIssue` spills.** The lot balance comes down first, so the placement
  must follow or the two disagree; if a concurrent write emptied the named
  location since planning, it takes what is there and spills the rest across the
  lot's other placements before logging loudly.
- **A transfer changes WHERE, never WHAT IT COST.** `lib/inventory/transfers.ts`
  does not use `commitReceipt`/`commitIssue` — both change the lot's remaining
  balance, which would be wrong here and would also re-date the cost layer,
  quietly corrupting FIFO order. It moves placements only. The GL is touched
  **only** when the two locations map to different inventory accounts
  (`stock_locations.inventory_account_id`, falling back to the item's asset
  account); otherwise nothing changed in the books and a self-cancelling entry
  would be noise. New `StockTransfer` doc series (`STF-`) — deliberately NOT the
  existing `Transfer` (`TFR-`), which is a *bank* transfer.
- **Locations are created on demand, not seeded.** Migration `0087` back-fills a
  "MAIN" store only for orgs that already hold stock; everyone else gets one
  from `ensureDefaultLocation()` at first use. Seeding every org would put a
  "Main Store" in front of every Receivables-only tenant — the same mistake as
  seeding Suspense into every chart of accounts. The race (two first-receipts,
  no transactions) is closed by the partial unique index on
  `(org_id) where is_default`, not by a lock.
- **Deliberate**: an org *without* the manufacturing module that posts a
  document containing a tracked item will still get a default location created,
  because `lib/accounting/documents.ts` is not module-gated. That is correct —
  its stock genuinely needs a home — and invisible to them, since the Locations
  screen is behind the module gate.
- Documents record their own placement: `goods_receipts.location_id`,
  `sales_shipments.location_id`, `production_runs.consume/output_location_id`,
  `job_work_orders.dispatch/receive_location_id`. All nullable — a NULL resolves
  to the org default at posting time, which is what keeps every pre-existing
  path working unchanged.
- **Historical `inventory_movements` are NOT back-filled with a location.** A
  NULL on an old row means "recorded before locations existed"; stamping the
  default onto them would make the movement history assert a physical fact that
  was never observed. Reversal of such a movement restores to the org default,
  because the lot balance goes up and a placement must go up with it.
- **UI**: Supply Chain → Inventory → Stock Transfers and Locations. Both sit in
  Inventory rather than a new "Setup" group — a location is master data about
  where stock lives exactly as Products & Materials is master data about what it
  is, and a two-entry Setup group would split one idea across two places.
- **One picker, four consoles.** `components/location-picker.tsx` holds
  `useStockLocations()` + `<LocationField>`, used by Receiving, Shipping, Build
  and Job Work. Built once for the same reason `resolveLocationId` lives in one
  module: three copies of a control drift, and the one that drifts is the one
  nobody is looking at. **It renders nothing when the org has fewer than two
  active locations** — a single-site business should not be asked to choose
  between one option, and the server resolves the default anyway. Same rule the
  pay-link surfaces follow: hide the affordance, never show a dead one.
  - `issueOnly` hides Quarantine on the *issue* side (ship from, consume from,
    dispatch from). The server refuses it regardless; hiding it stops someone
    finding out only after pressing Post.
  - Receiving and Build-output default to the org default; Shipping, Build-consume
    and Job-Work-dispatch default to blank = "Anywhere", which is the
    pre-locations FIFO behaviour and still right for one site. Job Work receive
    defaults to "As planned at dispatch", falling back to the order's own
    `receiveLocationId`.
- **Stock Status and the by-lot report carry a "Where" column.** Both resolve
  placement in ONE query for the whole org (`placementsByItem`/`placementsByLot`
  in `app/api/inventory/reports/route.ts`) — a per-item round trip would be a
  query storm on a catalogue of any size. A single location shows its code only;
  the quantity split is spelled out only when stock is genuinely in more than one
  place.

## ⚠️ Migration-drift bugs found & fixed (2026-08-29)

Running a from-scratch `npm run db:migrate` against a fresh database (rather
than an already-provisioned one) surfaced two real, previously-latent bugs —
columns the application code has always required that no migration ever
actually created/relaxed. Both are fixed (`0066_external_id_nullable.sql`,
`0067_invoices_source.sql`), but the lesson generalizes: **a schema change
someone applied by hand or via `drizzle-kit push` on a live database, without
also writing the equivalent migration file, is invisible until someone
migrates a truly fresh database.** If a column exists in `db/schema.ts` and
the app writes to it, but you can't find the `ALTER TABLE`/`CREATE TABLE`
that added it in `db/migrations/`, that's this exact bug waiting to happen
again — worth a periodic from-scratch migration test on a throwaway database.

- `accounts`/`ap_items`/`ap_tax_rates.external_id` carried a `NOT NULL` left
  over from before these tables supported native (non-QBO/Xero) records —
  `schema.ts` has declared all three nullable for a long time ("null for
  native records"), and every native insert path has always sent
  `externalId: null`, but no migration ever dropped the constraint. Blocked
  **every** native account/item/tax-rate creation on a fresh database.
- `invoices.source` is written by `lib/qbo-sync.ts`'s QBO ingestion inserts
  AND `lib/accounting/documents.ts`'s `bridgeNativeInvoice`, and read nowhere
  (grepped — no logic depends on it, so backfilling existing rows to
  `'native'` is safe), but the column was never migrated at all. Blocked
  **QBO invoice sync itself**, not just the native bridge — the more
  consequential of the two.

## Data Studio (bulk import/export, `app/(app)/batch/`)

Spreadsheet-driven bulk operations against QBO/Xero — import, export, update,
delete for ~32 entity types. `lib/batch/entities.ts` is the registry: each
entity declares its `columns`, a `build` (sheet → QBO payload), `toRows`
(QBO record → sheet rows), and the `refs`/`reverseRefs` lists to resolve.

**Three things must agree, or a column is a lie:**

1. `columns` — what the header row promises
2. `toRows` — what the export actually fills in
3. `build` — what the import actually reads back

A column present in (1) but missing from (2) exports blank; missing from (3)
means the user's edit is silently discarded on import. Bank Deposits had NINE
such columns (`Received From` most damagingly — the payer name, without which
an export is useless for reclassifying). When adding or touching an entity,
check all three, and prefer a scripted round-trip check (feed a realistic QBO
payload through `toRows` → write the xlsx → `build` it back) over eyeballing.

**Update (modify) always re-reads the record and uses ITS SyncToken, never
the sheet's.** A downloaded sheet's SyncToken is only as current as the
moment it was downloaded — anything touching the record afterward (another
job, a scheduled sync, or just time passing before the edited sheet is
re-uploaded) makes it stale. QuickBooks rejects a stale SyncToken with
"[name] is working on this at the same time" — its generic wording for
"this token isn't current," which fires whether or not anyone is actually
concurrently editing it. `commitOneDoc` (`lib/batch/commit-one.ts`) already
re-reads the record for the estimate-link check and the CustomField merge
(the two full-update fixes above); it just wasn't using that fresh read's
SyncToken in the outgoing payload — still sending the sheet's stale one,
which is exactly what surfaced this false "multiple users" rejection in a
single-user org. Falls back to the sheet's value only if the re-read itself
fails, so a network hiccup doesn't turn into a hard failure when a
plausible token was already in hand.

**Every write operation (import, delete, bulk-edit, update) must go through
ONE shared per-document commit function — `lib/batch/commit-one.ts`'s
`commitOneDoc`.** Fixing a bug in shared logic doesn't help if a second,
independent copy of that logic exists elsewhere and keeps running unfixed.
That's exactly what happened here: `commitOneDoc`'s sparse-vs-full-update
fix (below) was correct, but `commit-runner.ts` — the whole-job runner
behind the dedicated `/batch/modify` screen (`/api/batch/upload/commit`,
used whenever a job is small enough to run inline, ≤100 docs) — had its
OWN independent inline copy of build+estimate-safety-check+sparse+qboPost,
never updated. A user editing a two-line deposit down to one line and
re-uploading through `/batch/modify` kept hitting the still-broken copy,
appending the edited line on top of the original two. `commit-runner.ts`
now calls `commitOneDoc` like `chunk-runner.ts` already did — one
implementation, not two. **Lesson: after any correctness fix to shared
logic, grep the whole tree for the pattern you just fixed** (`sparse`, in
this case) to confirm there isn't a second copy still doing the old thing.

**Update (modify) on a line-item entity must NOT be a sparse patch —
`lib/batch/commit-one.ts`'s `shapeModifyPayload`.** QuickBooks' documented
sparse-update rule for the `Line` collection: a line without its own
line-level `Id` is a NEW line; anything not mentioned is left alone. Data
Studio never round-trips QBO's per-line ids (only the document-level
`Id`/`SyncToken`), so every line in an update payload is always id-less —
under `sparse:true` that meant every "Update" on a downloaded, edited sheet
APPENDED the sheet's lines instead of replacing the old ones (the actual
bug behind "I edited the lines and QuickBooks shows extra ones now"). Fix:
whenever the built payload carries a `Line` array, do a FULL (non-sparse)
update instead — QBO then treats the submitted lines as the complete new
truth. The cost of going full is that any header field QBO tracks that the
builder doesn't send gets reset; the sales/purchase builders already model
tax fields (`GlobalTaxCalculation`, per-line `TaxCodeRef`) on both create
and update, so that wasn't a new gap — `CustomField` was the one real one,
now merged forward from the existing record. Entities with no `docKey`
(list entities, Transfer, TimeActivity, …) never carry a `Line` array and
are untouched — still a correct, safe sparse patch.

**Open investigation — removing a line from a QBO Deposit.** A full update on a
Deposit returns **200 OK but keeps every line omitted from the payload** (seen in
the importer and in a controlled `deposit-reduce` diagnostic that echoed QBO's own
line objects back). A first delete+recreate fix was reverted: it gives the deposit
a NEW internal Id and resets its bank reconciliation, which isn't acceptable. Still
being determined (via the read-only-plus-one-mutation `deposit-reduce` diagnostic,
now using a real `?operation=update` and reporting the response Id) is whether an
in-place line delete is possible at all, or whether the earlier tests were confounded
by omitting `?operation=update`. Don't ship another deposit-line-removal fix on the
money path until that's settled. Verify any change here
with `shapeModifyPayload` directly (pure, no I/O) rather than a live script
against `qboPost`/`qboReadOne` — tsx's module interop doesn't preserve ESM
live bindings for named function imports, so monkey-patching those from
outside the module silently no-ops and the real functions run instead.

**Every write operation (import, delete, bulk-edit) runs on ONE shared,
resumable engine — `lib/batch/lease.ts`.** It didn't used to: upload had a
lease/cursor design (chunk-runner.ts), delete ran its whole loop synchronously
in the HTTP handler with a single `db.update` at the very end, and bulk-edit
`await`ed its whole job inline before the response returned (its client-side
poll() was dead code — the job was always already "done" by the time the
first poll fired). Both of the non-upload paths meant: past a few hundred
records, or any hiccup, the platform could kill the function mid-loop with
an unknown number of QuickBooks writes already done and **zero record of
which ones**. For delete that's worse than it sounds — there's no source
file left afterward to diff against and see what's missing.

The fix generalized upload's pattern rather than inventing three fixes:
`claimChunk`/`recordItem`/`finishChunkCall`/`runChunkLoop` in `lease.ts` are
the whole primitive (atomic UPDATE-based, since neon-http has no
transactions — see the gotcha below). `chunk-runner.ts` (upload/modify),
`delete-chunk-runner.ts`, and `fieldedit-chunk-runner.ts` are thin adapters:
each just supplies "what is item N" and "how do I process one item."

**Processing is server-driven, not browser-driven.** The client used to
`while(!done)`-loop calling `/api/batch/upload/chunk` itself — so closing the
tab, a laptop sleeping, or a flaky connection outlasting the retry budget
silently stopped the import at whatever cursor it reached. `runBatchChunkLoop`
(`inngest/functions/batch.ts`) now drives every chunked job via Inngest event
self-chaining (`step.sendEvent` back to itself until `done`), independent of
any browser tab. The client still fires one best-effort "nudge" after
starting a job (matching the existing dual-trigger pattern in
`commit-runner.ts`) and then just polls `GET /api/batch/jobs/[id]` for
progress — the same poll() function now works for all four flows, not just
Xero's legacy whole-job path.

**`lib/batch/reap.ts` resumes before it gives up.** The old reaper (in both
`GET /jobs` and `GET /jobs/[id]`, duplicated) only ever flipped a stuck job to
"failed" after 5 minutes, with a vague "stopped part-way" message that never
said how many records were never even attempted — which is the exact shape
of the reported bug (a 300-row import showing 70 success / 1 failed, with the
other 229 unaccounted for anywhere). Now: a stuck CHUNKED job (leaseUntil is
the structural marker — set, already-expired, at job creation by every
chunked start route) gets nudged via the same Inngest event rather than
failed outright, and only gives up after ~20 minutes without progress
(`lib/batch/stale.ts`), with
an honest count (`"71 of 300 attempted — the remaining 229 were never
attempted"`). A `batchJobWatchdog` cron (every 15 minutes) does the same thing
independent of anyone opening Job History, so an interrupted run self-heals
without a human noticing. Legacy whole-job runners (Xero commit, scheduled
QBO imports) never set `leaseUntil` — that's what tells the reaper/watchdog
they're not chunk-resumable, so they still just age out at the original
5-minute cutoff. **This distinction matters**: a watchdog query that also
matched `leaseUntil IS NULL` would treat every *healthy, currently-running*
legacy job as "stale" on every tick and fire a second, concurrent processor
at it — a real duplicate-QBO-writes bug caught during review, not shipped.

**One narrow, pre-existing risk this doesn't close**: if the QBO write for
one item succeeds but the process is killed before `recordItem` commits that
result, a retry reprocesses the same item — a possible duplicate create, and
if it happens the id is also never logged, so Undo can't find it either. This
was already true of the original upload-only design; extracting it to a
shared engine didn't add or remove the exposure. It's rare (the window is one
DB write, not the whole chunk) but real — worth a proper idempotency-key
design if it ever shows up in practice.

**Dropdowns live in `lib/batch/dropdowns.ts`, shared by the template AND the
export.** They were originally only in the template route, which is backwards:
the export is the file people actually edit, so it's the file that most needs
valid picks. `refKindForColumn` (`lib/batch/ref-columns.ts`) maps a column name
to its QBO list; `UNION_COLUMNS` handles columns that legitimately accept more
than one kind (a deposit's "Received From" may be a customer, vendor OR
employee — offering only customers makes a real vendor refund look invalid).
CSV can't carry validations, so xlsx is the format to prefer for round trips.

`RefResolver.preload` is parallel and swallows per-list failures, so adding
kinds costs ~the slowest list, not the sum.

### Projects in Data Studio — and why they carry no custom fields (2026-10-08/09)

Requested: bring QBO Projects into Data Studio. A `project` entity exists
(`lib/batch/entities.ts`, "list" group) for exactly this — import, export,
update. Custom field support was attempted and then **deliberately removed**
once proven impossible; read this before trying again.

- **QBO has no separate "Project" API object.** A Project IS a Customer
  record with `Job: true` and a `ParentRef` — exactly the sub-customer model
  `lib/qbo-sync.ts` already treats as a project (see "STEP 5: Sub-customers
  as projects" there). The `project` entity reuses `qboEntity: "customer"` /
  `qboReadName: "Customer"` with a `qboClientFilter` of `Job === true ||
  !!ParentRef?.value` — the same disambiguation pattern Expense/Check/
  CreditCardCredit already use to share the "purchase" QBO entity.
  `buildProject` (builders.ts) requires a parent Customer only on CREATE
  (QBO itself refuses a parentless Job); an update doesn't re-require it,
  since the sparse patch leaves an omitted field alone. `mapProjectRow`
  (row-mappers.ts) is a trimmed `mapCustomerRow` — only the fields a Project
  actually uses (name, parent, contact info, address), not Title/Terms/
  ResaleNumber/etc.
- **Custom fields were built, then proven unreachable and removed —
  don't re-add them without reading this first.** The investigation went
  through three layers before landing on ground truth:
  1. First hypothesis: QBO's newer "App Foundations" GraphQL platform
     (`https://qb.api.intuit.com/graphql`, `appFoundationsCustomFieldDefinitions`)
     backs Customer/Vendor/Project custom fields, gated behind Intuit's own
     Silver+ partner tier — confirmed real (Intuit's docs, the
     `IntuitDeveloper/Sampleapp-Customfields-Nodejs` sample), but a dead end
     for *reading an already-set value*, since that only gates *managing
     definitions* via GraphQL — reading a value off a record is a plain REST
     concern.
  2. Second hypothesis: the field shows on Invoices/Estimates (confirmed
     working, user-verified) and is "the same field" on Projects, so it
     should be sitting in the Customer record's own `CustomField` array,
     readable with no new scope. Tested directly against production data:
     **0 of 1833 Customer records in a real connected org carry any
     `CustomField` at all** (`/api/batch/debug/record?entity=customer&list=1&
     withCustomFields=1`), including the specific project being tested.
     Ruled out.
  3. **Ground truth, proven by matching record IDs across two systems**: QBO's
     modern Projects feature (even for a standalone company, not just
     QuickBooks Online Accountant's practice-management one) stores
     everything that makes a Project a Project — `status`, `startDate`,
     `dueDate`, `completedDate`, `projectNumber`, `projectSettings`
     (cost method, retainage %), **and custom fields** — in a separate,
     undocumented internal system (`Work_Project` / `Network_Contact`
     objects, Intuit's own "Work Management" GraphQL schema, custom field
     values as a JSON blob on an `externalReferences` entry:
     `externalKey: "CUSTOM_FIELDS"`, `externalBlob:
     '{"QBO":{"udcf_1000000004":"1"}}'`). Confirmed definitively: a captured
     browser payload for project "TEST 2026XXX" decoded to
     `ParentRef.value = 3755`; the SAME project's REST Customer record
     (`Id: 3756`) independently shows `ParentRef: {value: "3755"},
     customFieldCount: 0`. Same project, two systems, only one reachable.
     This schema appears nowhere in the public Accounting API or the App
     Foundations docs — it's Intuit's own first-party web client talking to
     its own backend, almost certainly authenticated by browser session, not
     an OAuth bearer token a third-party app holds. **Not pursued**:
     reverse-engineering an undocumented internal endpoint into a
     production financial app's money-adjacent code is not something to do
     on a guess, and there is no legitimate way for this app to reach it.
  - **What this means going forward**: the `project` entity can only ever
    carry the thin "shadow" Customer fields (name, parent, contact info,
    address) — never status, dates, budget, or custom fields, for ANY org,
    not just this one. That's a permanent architectural ceiling, not a TODO.
    If a future request asks for Project status/dates/budget/custom fields
    in Data Studio, this is why it can't be built, and the proof is above —
    don't re-run the investigation from scratch.
  - **Reverted, cleanly, once proven dead**: `qboCustomFieldsInclude`
    (`BatchEntity`, `lib/batch/types.ts`), the `include` parameter threaded
    through `qboReadOne`/`qboQueryAll`/`qboQueryPage`
    (`lib/batch/qbo-client.ts`), the Custom Field Name/Value columns and
    `__customFieldEdits` wiring on `project` (entities.ts, builders.ts,
    row-mappers.ts) — all removed rather than left as dead, misleading
    infrastructure. What's still live and unaffected: the classic
    `CustomField` splice mechanism itself (`readCustomFieldEdits`,
    `putCustomFields`, `shapeModifyPayload`) — still exactly what powers the
    already-working Invoice/Estimate/PO custom field columns, untouched.
  - **One genuine, permanent bug fix survives from this investigation**:
    `shapeModifyPayload` used to read `__customFieldEdits` off the payload
    and silently discard it for every no-lines (list) entity — `Customer`,
    `Vendor`, `Transfer`, `TimeActivity`, any future list entity — because
    only the has-lines branch ever applied the splice. No existing entity
    happened to trigger it (transactions always have lines), but it was a
    live landmine for the next one that would. Fixed to splice onto the
    sparse patch too, pinned in `tests/batch-custom-fields.test.ts`'s
    "no-lines (sparse) entity" describe block, proven against the pre-fix
    behavior. Kept — this is real, general-purpose correctness, independent
    of Projects ever having custom fields.
- **Bulk Edit (`/batch/bulk-edit`) was deliberately NOT extended to
  Project** — moot now that there's no custom field to bulk-set, but also
  true for Class/Location/Email: its UI is built around TRANSACTION shape
  (`bulk-edit/search`'s query filters on `TxnDate`/`CustomerRef`, fields
  Customer/Project records don't have). The spreadsheet Update flow
  (download → edit → re-upload) is the supported path for bulk Project edits.
- **There are TWO unrelated things both called "Projects" in the QBO
  ecosystem** — don't conflate them if this comes up again:
  1. **Per-company sub-customer Projects** — what the `project` entity
     targets, reached via the public Accounting REST API.
  2. **QuickBooks Online ACCOUNTANT's practice-management Projects** — the
     firm-side tool an accounting practice (like Prime Accountax itself)
     uses to track its own engagements with clients. This is where the
     `Work_Project`/`Practice_Client` payload above was captured FROM — a
     different screen than a connected client's own company Projects
     feature, though it turned out both ultimately store their rich data
     the same way (ground truth #3 above covers both).

## Where things live

- `app/(app)/` — the authed app (dashboard, board, invoices, customers, payables,
  reporting, settings, admin, …). `app/(app)/layout.tsx` = shell + ThemeProvider.
- `app/api/` — route handlers. `app/owner-portal/`, `app/register/` — public.
- `components/` — `board-list.tsx`, `sidebar.tsx`, `data-provider.tsx` (client
  data context), `theme-provider.tsx`, UI primitives in `ui.tsx`.
- `db/schema.ts` — the whole schema. `db/migrations/` — SQL + `meta/_journal.json`.
- `lib/` — domain logic: `ledger.ts` (GL engine), `portal.ts` (recompute/tokens),
  `qbo-sync.ts`/`xero-sync.ts`, `mailer.ts`, `escalation-types.ts`,
  `receivable-composition.ts`, `format.ts`, `crypto.ts`, `api.ts`, `billing.ts`.
- `inngest/` — background jobs (scheduled chases). `scripts/` — migrate/seed/backfill.
- `mobile/` — React Native (Expo) mobile app, separate `npm` project (its own
  `package.json`/`node_modules`, not part of the Next.js build). Organised by
  **department** (`mobile/src/departments.ts`, role-gated): **Operations**
  (Receiving / Production / Shipping) and **Receivables** (the rep portal —
  overview, invoice list + detail with promise/dispute/note/stage actions,
  escalations, customers). See `mobile/CLAUDE.md`. Talks
  to the same `app/api/` routes as the web app, but via a bearer-token auth
  path (`app/api/mobile/auth/*`, `lib/mobile-auth.ts`) since RN can't use the
  httpOnly session cookie — `lib/api.ts`'s `requireOrg()`/`requireAuth()`
  accept `Authorization: Bearer <token>` as a fallback, re-validated against
  the DB exactly like the cookie path. Not yet run on a device/simulator.

## Working style

- Commit messages are detailed and explain the *why* — a fresh session should be
  able to reconstruct recent work from `git log`.
- Branch off `main` for anything non-trivial; `main` auto-deploys.
- End commit messages with the Co-Authored-By trailer.

## MCP server — users connect their own Claude / ChatGPT / any MCP client (2026-11-03)

Decision: the integration is an MCP server that the user's own AI client connects to
(not an in-app chat that takes their API key). The model's cost is their subscription,
and their AI can combine us with their other connectors. Endpoint `POST /api/mcp`;
OAuth 2.1 with dynamic client registration and PKCE S256. Migration `0125`.

- **Permissions are NOT re-implemented.** Every tool call is replayed over HTTP against
  our own `/api` under a 60-second token for the user's CURRENT role
  (`lib/mcp/api-call.ts`), so `requireOrg()`, role checks and module gating answer as in
  the browser. Membership/status are re-read per call, so removing access bites at once.
  The origin called is pinned to config (`NEXTAUTH_URL` …, `lib/mcp/origin.ts`), never the
  Host header, or the internal token could be sent to an attacker.
- **Tools are generic on purpose** (`lib/mcp/server.ts`): `whoami`, `list_api_routes`,
  `api_get` / `api_write` / `api_delete`, each offered only if its scope was granted.
  ~500 routes are already permissioned, and every QBO/Xero operation (Data Studio, syncs)
  is one of them; a wrapper per route would drift. `lib/mcp/route-manifest.ts` is
  GENERATED (`npm run mcp:manifest`) because Vercel cannot glob `app/api` at runtime;
  `tests/mcp-manifest.test.ts` fails if it is stale and if any credential/identity/billing
  route is reachable.
- **Four scopes**: read, write, delete, and `mcp:sensitive` (sends email, changes org
  settings / email settings / employee logins — `isSensitiveRoute`, matched on path
  SEGMENTS so a future `/…/send` is caught). Sensitive exists because the review showed a
  prompt-injected model plus plain "write" could email customer data out or add a silent
  CC. **Nothing beyond read is ever pre-ticked on the consent screen, and never from URL
  parameters** — a link from an attacker must not be one click from full access.
- **Delete confirmation is a signed token** bound to the connection and the exact
  arguments (5 min). It proves the call was SEEN, not that a human agreed — the client's
  own tool-approval prompt is the human control. `api_delete` is marked destructive so
  clients ask.
- **Deny-list** (`lib/mcp/policy.ts`): admin, auth, mobile, billing, cron, webhooks,
  mailbox credentials, user/role management, and any path segment named
  `callback|connect|disconnect|mfa|reset-password|webhook`. Paths with ANY percent-encoding
  are refused: an encoded letter routes to the real handler while module gating (matched on
  the raw `x-app-path`) would not recognise it.
- **Tokens** are opaque, stored as SHA-256 only, individually revocable (the mobile JWTs
  are not); codes and refresh rotation are one atomic UPDATE each (neon-http has no
  transactions). Redirect URIs: https, loopback http, or an ALLOWLISTED app scheme
  (`ALLOWED_APP_SCHEMES`) — never an arbitrary custom scheme (OS protocol handlers).
- **Middleware** lets `/api/mcp/**`, `/.well-known/**`, `/oauth/authorize` through
  unauthenticated; each authenticates itself. `/api/mcp/oauth/approve` is the one
  cookie-authenticated POST and requires a same-origin `Origin` header. Login honours
  `?next=` ONLY for `/oauth/authorize?…` with no control characters.
- **Audit**: reads, writes and deletes are all logged (`mcp_read|write|delete`, meta has
  client + method + path), because with writes gated, reading is how data leaves.
- **Gotcha**: `tsconfig` has `strict:false`, so `!x.ok` does NOT narrow a discriminated
  union; write `x.ok === false`.
- **Hardened after the first live user's report (2026-11-03)** — EDC, `company_admin`:
  - **Fifth scope, `mcp:accounting_system`** ("Change QuickBooks / Xero"), off by default:
    every non-GET under `/api/batch` and any `/push` route (`isAccountingSystemWrite`). A
    Data Studio `/search` is a POST that reads, so it is NOT gated. These writes are capped
    at **100 records per call** (`largestArray` over the body) and go through the SAME
    describe-then-confirm token as a delete — the "preview before a QBO write" asked for.
  - **PII**: response values under keys like SSN / date of birth / NI number / passport /
    password / tokens / IBAN are redacted (`redactText`, keys normalised so Data Studio's
    "Birth Date" column is caught) — and redaction runs BEFORE truncation, because a
    truncated JSON body can't be parsed and so couldn't be redacted (api-call now reads up
    to 2 MB; server.ts cuts to 100k after). The Data Studio `employee` entity is refused
    outright (`REFUSED_ENTITIES`).
  - **Several "bugs" were MCP-layer artefacts, now refused with a reason** (`REFUSED_PATHS`):
    `/api/qbo` and `/api/xero` roots START a browser OAuth (the reported 307 + binary);
    `/api/group/**` reads a browser-picked group via `requireGroupScope()`'s cookie-only
    `auth()`, so a connection always got 401; `/api/batch/download|template|upload` move
    spreadsheet FILES. The download "timeout" was our 25s call cap — now 55s, route
    `maxDuration` 120.
  - **Attribution**: every audit row carries `ref` = the id the app returned (a Data Studio
    `jobId`), so a QBO change made by AI is traceable from its job.
  - **Usability pass (same day)**: `api_get` takes `limit` (default 100, max 500),
    `offset` and `fields`, applied in the MCP layer (`lib/mcp/shape.ts`) to the response's
    largest list one or two levels down, with a note giving the next offset — so every
    route pages without being rewritten (the route still runs its full query; this saves
    the model's context, not the database). Order is redact → page → truncate. The
    manifest now records each route's query parameters, read from its source with a regex
    restricted to URLSearchParams receivers (so `headers.get`/`cookies.get` never count);
    it gives names only, not whether a parameter is required. `/api/projects` honours
    `search` (code or name, ilike) and `status`. `bulk-edit/meta` returns
    `connected: null` + `reason` for an unsupported type instead of `false`, and the
    Bulk Edit page shows the reason.
  - **Still not done from that report**: live QBO reads for Data Studio entities, a
    standard async-job pattern, per-currency AR, request-BODY docs per route, and the
    data-integrity questions (sync-log `qboTotalAR`, count drift, €0.01 balances) — the
    last need a read-only look at production, not MCP changes.
- **Users find it at Settings → AI connections** (`/settings/ai-connections`, a card in
  the hub's Connections section). It shows the connection address built from
  `window.location.origin` (so it is right on any domain or white-label subdomain),
  step-by-step setup for Claude, Claude Code (`claude mcp add --transport http …`) and
  ChatGPT/others, and lists/revokes the user's own connections. OAuth means there is
  nothing to copy but the URL: the client discovers `/.well-known/*`, registers itself,
  and sends the user to the consent screen. Verified on a dev server: both discovery
  documents, the 401 + `WWW-Authenticate` header, CORS preflight and the malformed-request
  page respond correctly; the DB-backed parts could not be exercised (see below).
- **Not built / not verified**: the connections list and a full connect have not been
  clicked through (the dev server cannot reach Neon over TLS here, and 0125 is unapplied);
  no rate limit on tool calls (register/token are
  limited per IP); no refresh-token reuse detection; clients are self-registered and
  unverified (the consent screen says so); nothing has run against a database or a real
  client — **migration 0125 has not been applied anywhere**; `NEXTAUTH_URL` must be set in
  production or the server cannot call itself.

## QuickBooks API passthrough for AI connections (2026-11-04)

Asked for: "through the MCP connection, do anything that a QBO application using the
app's existing OAuth connection can do". `POST /api/qbo/api` takes
`{ method, path, query?, body?, preview?, idempotencyKey?, withCount? }` and sends it to
`/v3/company/{realmId}/{path}` with the org's stored, auto-refreshed token. The MCP tool is
`qbo_api`. User guide: `docs/mcp-qbo-api.md`. Migration `0126` (additive).

- **`lib/qbo/passthrough.ts` (pure) classifies every request** as read / write / delete,
  plus `sends` for `<entity>/<id>/send`. Paths are an allowlist (`query`, `reports/<Name>`,
  `cdc`, `batch` ≤30 items, `<entity>`, `<entity>/<id>`, `<entity>/<id>/send`,
  `preferences`); query parameters are an allowlist; a client may not set `requestid`.
  **`operation=void` is a delete** — it zeroes the transaction for good. A batch takes its
  most dangerous item's kind. PDFs and uploads are refused (files can't cross a tool call).
- **Admin-only** (`company_admin`/`super_admin`). The QuickBooks API sees the whole company
  file and knows nothing of the app's per-user limits (rep scoping), so it is not offered
  to other roles at all.
- **Grants**: reads need `mcp:read`; writes `mcp:accounting_system`; deletes/voids also
  `mcp:delete`; sends also `mcp:sensitive` (`qboScopesNeeded` in `lib/mcp/server.ts`).
  `/api/qbo/api` is in `REFUSED_PATHS`, so `qbo_api` is its only door — through `api_write`
  every QuickBooks call would look like a plain write.
- **Changes are confirmed** with the same signed-token pattern as deletes, bound to the
  exact request and the `idempotencyKey`. `preview: true` sends nothing (QuickBooks has no
  validate-only mode: it returns the request and, for an update, the record as it stands).
- **Idempotency**: every write carries a QuickBooks `requestid`, derived from the caller's
  key, or — when there is none — from the confirmed binding + token, so a retried confirmed
  call returns QuickBooks' first answer. Only writes WITH a `requestid` are retried on
  429/5xx; reads always are.
- **Organisation switches** (`organisations.ai_writes_enabled` / `ai_deletes_enabled`,
  default true): Settings → AI connections, admin-only, `PATCH /api/mcp/settings` (refuses a
  `via:"mcp"` token and a cross-origin request). They bind **every** AI write/delete tool,
  not only QuickBooks, and fail closed if the org row can't be read.
- **`via: "mcp"`** is a new claim on the 60-second internal token (`signAccessToken`'s third
  parameter, surfaced by `resolveSession`). Only the MCP server mints it; it is how a route
  tells an AI call from a person.
- **Rate limit** 450/min per realm (QuickBooks allows 500; the app's own sync needs room).
  QuickBooks' 10-concurrent-request limit is NOT tracked.
- **Audit**: every call, read or write, is `qbo_api_call` with `via`, the request, status,
  `intuit_tid` and a redacted, 4,000-char copy of request and response.
- **Write-back**: a successful change sends `qbo/sync-org` (event id deduped per org per
  minute), so the incremental sync pulls it into the app.
- **Hardened after a security review (same day)**: `include` only on reads (it can change
  what a write does); a batch `Query` item that also names an entity/operation is refused;
  `operation` is trimmed and lowercased; **Employee records are refused** (query, record, cdc,
  batch — same rule as Data Studio); `TaxIdentifier`/tax-id keys are redacted; a caller's
  `idempotencyKey` is hashed WITH the request, so re-using it for a different change is
  not mistaken for the first; retries stop starting after 30s and `maxDuration` is 120; a
  failed audit write is logged, never turned into an error after QuickBooks applied it.
- **Not verified**: nothing has been called against a real QuickBooks company — unit tests
  only (`tests/qbo-passthrough.test.ts`). Payments scope (`com.intuit.quickbooks.payment`)
  is not requested.

## QuickBooks API for AI connections — FULL access (2026-11-04, later the same day)

Asked: "I want user to have full access to the QBO API when they are connected to our MCP".
Decided with the product owner: **admins only and the confirm step both stay**; lifted: any path
or parameter, Employee records, PDFs/attachments, and the Payments API. This SUPERSEDES the
allowlist, the Employee refusal and the no-files rule in the section above.

- **Classification is the one thing kept**, because grants, kill switches and confirmation key
  off it. An unfamiliar path is classified by METHOD (GET read, POST write, delete/void in
  `operation` or `include` makes it a delete), so opening the API never lets a change pass as a
  read. Paths still may not contain `..`, `.` or empty segments.
- **PDF = link, not bytes** (`lib/qbo/file-link.ts`, `GET /api/public/qbo-file?t=`): signed with
  AUTH_SECRET, one org + one `<entity>/<id>/pdf` path, 10 minutes, and the minting user must STILL be
  an active admin when it is opened. Base64 in a tool result is useless to the model.
- **Upload** is JSON `{fileName, contentType, base64, attachable}` sent as QuickBooks multipart, max
  3 MB decoded (Vercel's ~4.5 MB body limit after base64).
- **Payments API**: `payments/...` → `/quickbooks/v4/payments/...`, idempotency via the `Request-Id`
  header. Charges, eChecks, captures and refunds are `movesMoney` and need `mcp:sensitive` too.
  The OAuth scope `com.intuit.quickbooks.payment` is requested ONLY when `QBO_PAYMENTS_SCOPE=1`:
  a scope the Intuit app isn't configured for fails every connect. Not switched on yet.
- **Redaction for qbo_api is credentials-only** (`redactJson(v, "credentials")`): passwords, tokens,
  bank account/routing and card numbers. App routes keep the full personal-identifier redaction,
  and the audit log stays fully redacted. An upload's base64 is logged as its size.
- **Not verified**: nothing has been called against a real QuickBooks company or the Payments API;
  the multipart upload shape is from Intuit's docs, unit tests only.

## PAX Console — in-app chat on the user's OWN model (Phase 1, 2026-11-05)

Module `pax_console` (opt-in per org like `manufacturing`; sidebar workspace "PAX Console", page `/pax-console`).
Built because MCP needs a custom connector many users cannot add. It is a SECOND DOOR onto the same tools, not a
second permission system. Migration `0128` (three new tables, additive; **not yet run against any database** — it
runs in `vercel-build` on the first push). Scope doc: the "PAX Console: scope and requirements" artifact.

- **Same tool code as MCP.** `lib/pax/tools.ts` offers exactly `whoami`, `list_api_routes`, `api_get` and runs them
  through `callTool` (exported from `lib/mcp/server.ts`), so the route deny-list, redaction, paging and the replay of
  every call under the signed-in user's own role (`callInternalApi`) are literally the same code. **Phase 1 is READ
  ONLY**: a call to anything else is refused in `runPaxTool` even if a model invents it, `aiSwitches` fails closed
  and `callQbo` is stubbed (`lib/pax/context.ts`). `/api/pax-console` is in `BLOCKED_PREFIXES` so no AI tool can read
  its own settings or conversations. The module owner is registered in `PAGE_OWNERS`/`API_OWNERS`.
- **Key per USER, not per org** (`user_ai_models`). Encrypted with `lib/crypto.ts`, never returned to a browser
  (public shape = last four only), never in an audit row or an error (`describeProviderError` redacts it). A saved key
  is only sent to the place it was saved for: changing provider or address needs the key typed again.
- **One OpenAI-compatible adapter** (`openai` SDK + baseURL) reaches ~40 providers (`lib/pax/providers.ts`). An
  address we are not sure of is left for the user to type (`needsBaseUrl`), never guessed. Azure, Bedrock, Vertex,
  Databricks, watsonx, Replicate and the LOCAL runners (Ollama, LM Studio, llama.cpp) are listed as "planned": the
  local ones must be called from the browser, because the server cannot reach a user's own computer.
- **A user-typed endpoint is called from OUR server, so it is SSRF-guarded in two places**: `validateEndpoint`
  (https only, port 443 only, no userinfo/localhost/private suffixes) and `lib/pax/safe-fetch.ts`, which connects
  with a `lookup` that checks every resolved address AT CONNECT TIME (closes DNS rebinding) and treats any redirect as
  an error. `isPrivateAddress` parses IPv6 properly and ALLOWLISTS global unicast only — a regex denylist missed the
  hex form `::ffff:7f00:1` and NAT64/6to4/Teredo (found by security review). Fixed provider addresses keep the
  default fetch.
- **What is stored is the WORDS, never the data.** `pax_messages` keeps the user's messages, the model's answers and
  which lookups it made; tool RESULTS are neither stored nor replayed (`textOnlyHistory`). A result was read under the
  access the user had then; replaying it after a demotion would hand the model data the user can no longer see, and
  it also means a stored tool/assistant pair can never be mis-ordered. A failed turn stores an assistant line saying
  so, so a conversation always alternates.
- **Concurrency**: one answer per conversation and two per user at a time (`lib/pax/inflight.ts`, per instance — a
  brake, not a guarantee), 30 messages / 5 min per user (DB rate limit), 6 steps, 3 calls per step, 100s turn
  budget, 45s per model call, no retries. 200 conversations per user, 400 messages per conversation.
- **Model tier** (`tierFor`): small models, reasoners and untested endpoints are "read" and may never be offered
  write tools. Stored now, acted on in Phase 2.
- **Not built / not verified**: nothing has run against a real model or a database, and the page was not opened in
  a browser (typecheck + 1,372 unit tests only). No markdown rendering (answers are plain text). No org-level
  provider allowlist or consent text yet — any user in an org that has the module can point it at any public https
  host, and the tool results go there. Writes with confirm cards, the QuickBooks tool, local models, retention
  settings and a mobile conversation list are Phase 2+.

## Equipment Phase Q1: a machine is linked, not re-entered (2026-11-02)

Shop-floor machines only. A machine was already three records — the bookable
`resources` row (type equipment), the `work_centres` row production hours are
charged to, and the `fixed_assets` row it depreciates as. Migration `0124` joins
them with two nullable FKs on `resources` (`work_centre_id`, `fixed_asset_id`,
`on delete set null`). **Partial unique indexes are the real guard** that a work
centre/asset belongs to one machine; the API pre-check (`checkMachineLinks`, 404
not in org / 409 already linked to <name>) only gives the friendly message, and
`isLinkRace` turns a racing save's 23505 into the same 409.

- **Usage is derived, never typed.** `lib/resources/machine.ts`
  (`usageForWorkCentre`, pure, 14 tests) reads completed MO runs
  (`production_runs.operation_hours` -> `mo_operations.work_centre_id`). Only
  Completed runs with an MO and a `producedDate` inside the window count; an
  undated run is never guessed into one. `GET /api/resources/[id]/usage`
  (default last 30 days, max 366).
- **Firm / estimated / not recorded.** An untouched completion defaults each
  operation's hours to the plan's share, so a figure built from defaults is the
  plan read back. `mo-completion.ts` now stores `entered` per operation
  (true = typed, false = defaulted); a run from before 0124 has none and is
  "not recorded". **A missing flag must never read as firm** — pinned by test.
  Only runs completed after deploy carry the flag.
- **Links are equipment-only and a person's attempt is REFUSED**, not silently
  dropped (an ignored field reads as saved). `undefined` leaves a link alone,
  null/"" clears, so an edit form that omits them cannot unlink a machine.
- **Cost is reporting-only, no posting**: MO completion already absorbs the work
  centre's overhead rate, so posting machine cost again would double count. For a
  linked machine show the work-centre rate; ignore `resources.cost_rate_per_hour`;
  depreciation is shown beside running cost, never summed with it.
- **Units trap for Q3**: equipment `daily_capacity` is slots/day (default 1), not
  hours. Available hours must come from `resource_working_hours.hours_per_day`
  (Phase B table; works for equipment but has no UI yet), with `est.` coverage
  honesty like the Utilization report.
- UI: Work centre / Fixed asset pickers and a "Usage, last 30 days" panel in the
  equipment drawer (`components/resource-list.tsx`). Each picker hides quietly if
  its list 403s (work centres need Manufacturing, fixed assets need Accounting).
- **Not done / not verified**: migration `0124` has NOT been run against any
  database; nothing clicked through in a browser (dev server cannot reach Neon).
  Q2 (planned maintenance windows, per-machine downtime via `production_downtime`)
  and Q3 (utilisation, downtime Pareto) are not built. The performance report
  still has its own inline per-work-centre aggregation, left untouched.

## Equipment Phase Q2: downtime and maintenance windows per machine (2026-11-02)

**No migration.** `production_downtime` is already recorded against a work
centre, so a linked machine's downtime is whatever is recorded against its work
centre (`loadMachineDowntime`) — no copy, no new column. A **planned maintenance
window is a downtime row whose start is still in the future** (reason
`maintenance`), so a booking and a stoppage share one table, one write path
(`/api/production/downtime`) and the Production performance report.

- **A window still ahead is a booking, not downtime.** `splitDowntime`
  (`lib/resources/machine.ts`, pure) puts a row that has not started into
  `upcoming` and counts it in no minutes however long it is. Past rows get
  elapsed minutes, split planned vs unplanned by `DOWNTIME_REASONS`.
- **Real bug fixed on the way: `downtimeMinutes` now clamps a known end to
  `asOf`.** It measured start-to-end, so a window booked for next week with an
  end date added its whole length to this week's total in the performance
  report. Finished stoppages read the same as before. Pinned in
  `tests/production-performance.test.ts`, proven to fail first (240 min counted
  for a window not yet started).
- `GET /api/resources/[id]/downtime?from=` (default 30 days back, max 366) ->
  `{ linked, workCentre, upcoming, happened, plannedMinutes, unplannedMinutes }`.
  `linked: false` for a machine with no work centre. Booking/logging/removing
  reuses the existing production downtime routes (Manufacturing module,
  `canPostInventoryTxn`), so writes keep their existing permission.
- UI: `components/machine-downtime-panel.tsx` in the equipment drawer — booked
  ahead, recent, and an add form. `datetime-local` is read as the viewer's local
  time and sent as an ISO instant.
- **Not done / not verified**: nothing clicked through in a browser. The performance
  report still counts a booked future row in its reason counts (minutes are 0).
  Nothing stops a booked window overlapping an MO's dates (MOs have no times), and
  nothing notifies anyone of an upcoming window. Q3 (utilisation, downtime Pareto
  per machine, work-centre rate beside depreciation) is not built.

## Equipment Phase Q3: machine utilisation report (2026-11-02)

`/resources/machines`, `GET /api/resources/machines/report?from&to` (default 30
days, max 366). **No migration.** Pure rules in `lib/resources/machine-report.ts`
(15 tests), db half in `machine-report-server.ts`, screen
`components/machine-utilisation-report.tsx`, sidebar link under Resources.

- **The denominator is NOT `resources.daily_capacity`.** For equipment that
  column is SLOTS per day (default 1), not hours; read as hours every machine is
  "1 hour a day". Available hours come only from dated `resource_working_hours`
  rows (the existing Phase B panel, now also shown for equipment as "Available
  hours"; its route already accepted equipment). A day no row covers contributes
  ZERO, via a forced `dailyCapacity: 0` fallback — proven to fail if the slots
  column leaks in.
- **A utilisation figure is stated only when dated hours cover EVERY day of the
  window.** Partial coverage shrinks the denominator and inflates the
  percentage, so the screen says "not stated" with the reason
  (no hours on record / partly on record / no working days). Over 100% is shown,
  not capped. Run hours that are not all typed read `est.` (same
  firm/estimated/not-recorded rule as Q1).
- **Running cost and depreciation are two columns, never summed.** Running cost
  = run hours x the work centre's labour + overhead rates (what production
  absorbs); depreciation = straight-line charge for the months the window
  touches (a month counts whole), NBV as at the window end. **Admins only** —
  the labour rate is a wage rate and NBV a balance-sheet figure; non-admins get
  no `cost` block at all.
- Downtime per machine reuses Q2 (`splitDowntime`) and the existing
  `paretoByReason`; only stoppages that STARTED in the window count (one that
  began before and runs into it is not apportioned). Run + operation read is the
  shared `loadCompletionRuns`, also used by the single-machine usage panel.
- **Not done / not verified**: the report ran against the dev database without
  error but no org there has a linked machine, so the per-machine fold, downtime
  and cost paths have only unit tests behind them. Not clicked through in a
  browser. No export, no per-machine drill-down, no OEE (no quality/performance
  factor — only availability-style utilisation).

## Resources Phase E: scope tiers (2026-11-02)

The last of the five phases. Migration `0123` — a **widening only**,
`resource_designations.access_level` from `varchar(8)` to `varchar(16)`,
because "department" is ten characters and the original width would have
refused the value outright. Check the column width before adding an enum value.

- **Visibility is a UNION of every reason you have to see someone, not a
  position on a scale.** The designation gives a linear tier (self -> team ->
  department -> all); **leading a project adds the people on it at ANY tier,
  including `self`**. Ordering those two against each other would invent a
  hierarchy that does not exist: a lead's project team and their own reports
  are different sets and neither contains the other. Same reasoning as Phase
  A's "leading a project IS the grant".
- **`department` widens what you SEE, never what you may APPROVE.** `canApprove`
  deliberately falls through to the management chain for it. A department-wide
  view must not quietly hand someone authority over people who do not report
  to them — two different rights, widened separately.
- **`ledPeopleIds` is resolved in `resolveActor` for everyone, not opt-in per
  route.** A route that forgot to ask would silently show a lead less than they
  may see, and a scope that changes depending on the caller is worse than one
  extra indexed query. `ledPeopleFor` costs one lookup that returns nothing for
  the overwhelming majority; the second query only runs when they actually lead
  something. Both the assigned and the people who logged time count — a lead is
  accountable for the work, not only for the plan.
- **Every narrowed page names its own scope** (`scopeLabel`, returned by the
  Compliance and Hours-Over-Plan routes and shown on both screens). A tier that
  resolves to nothing still says what it tried to show — "your department (none
  is set on your record)" beats a page that is empty for no apparent reason.
- `canOpenTeamReports` now also returns true for anyone leading a project: a
  lead needs the reports for work they are accountable for, whatever their
  designation says.
- **Proven against two real defects**: letting `department` confer approval
  fails exactly the test that separates seeing from approving, and making led
  people conditional on tier fails the one that says the grant is additive.
- **Not done / not verified**: migration `0123` has NOT been run against any
  database and nothing was clicked through in a browser. Department is a free
  varchar typed per person (`resources.department`) with no picker, so two
  spellings are two departments — a real risk worth a lookup table if anyone
  uses this seriously. Only the two Phase C/D screens print their scope; the
  older Resources reports do not yet.

## Resources Phase D: hours over plan (2026-11-02)

Phase D of the five-phase plan. Migration `0122`, additive. Rules in
`lib/resources/variance.ts` (pure, 15 tests), assessor in `variance-server.ts`,
nightly job in `inngest/functions/variance.ts`, screen at `/resources/enquiries`.

- **Over plan is a variance; UNDER plan is not an enquiry.** Someone who spent
  less than planned has not done anything that needs explaining, and a report
  that asks about both is a report nobody answers.
- **`unplanned` is kept apart from `over_plan`.** Against a zero baseline every
  hour is infinitely over, so folding them together would make a genuine
  overrun look like a rounding error beside work that had no plan at all.
- **A month is assessed only once it has ENDED and settled.** Assessing one
  still running accuses people of being behind on work they have not finished;
  assessing one with time still awaiting approval counts hours nobody has
  agreed to. "Settled" is checked PER PERSON — one straggler must not hold
  everybody else's month back — and a **fallback day (10th of the following
  month)** assesses regardless, because otherwise a single unapproved line
  keeps a month out of the report forever. That is the failure mode of every
  "wait until it is clean" rule.
- **The assessor keeps no state.** Every enquiry is keyed
  `(org, person, booking, month)` by a unique index and inserted with
  `ON CONFLICT DO NOTHING`, so a retry, a replay or two runs in a day open
  nothing twice. That index is the mechanism, not a safety net — do not
  replace it with application-side bookkeeping.
- **Planned hours come from Phase B's `plannedHours`**, so this agrees with the
  Utilization and Compliance reports by construction rather than by care.
  Actual is `approved` + `posted` only. A booking that was planned but never
  worked is an under-spend and raises nothing.
- **Who answers is Phase A's rule reused**: the project's lead where there is
  one, else the person's line manager, so nobody is asked by one manager and
  approved by another. Null when neither exists, counted as `withoutOwner`
  rather than guessed.
- **Answering and closing are separate actions**, because "explained" and
  "accepted" are separate facts. An open enquiry nobody answers for 14 days is
  stamped `escalatedAt` and reads amber; escalation is visible, not a
  notification.
- **The enquiry list widens the same way Phase A's approval queue had to**:
  visible when the enquiry is about someone you may see OR it was assigned to
  you, since a project lead is routinely not in their people's management
  chain.
- **The job** mirrors `chase.ts`/`recurring.ts`'s two-function shape (cron
  fans out one event per org; the per-org handler runs in isolation), fans out
  only to orgs that have the `resources` module, and uses `today()` (UTC) not
  `localToday()` — it runs with no viewer, same precedent as chase.
- **Proven against two real defects**: treating under-plan as a variance fails
  exactly the two tests that say otherwise, and assessing a month still running
  fails the two that guard the timing. A third bug was caught by the tests
  themselves — 1 Nov to 14 Nov is 13 elapsed days, not 14, and the expectation
  was wrong rather than the code.
- **Not done / not verified**: migration `0122` has NOT been run against any
  database, the nightly job has never executed, and nothing was clicked through
  in a browser. **Nobody is told an enquiry exists** — no email, no alert bell;
  it is a screen someone opens. There is no manual "assess this month" button,
  so the first enquiries appear only after the job's first nightly run. Phase E
  (project-lead and department scope tiers) is not built.

## Resources Phase C: timesheet compliance (2026-11-02)

Phase C of the five-phase plan. **No migration** — it reads what Phases A and B
already record. `/resources/compliance`, `GET /api/resources/compliance`, rules
in `lib/resources/compliance.ts` (pure, 16 tests).

- **Two failures, reported apart, and a week can be both**: NOT SUBMITTED (the
  hours handed in fall short of what that person was contracted to work) and
  NOT APPROVED (something was handed in and nobody has decided it). The second
  is the approver's failure, not the person's, so folding them together would
  blame the wrong party.
- **It reports the SHORTFALL, not a yes/no.** A week with nothing on it, a week
  in draft and a week only partly handed in are the same failure in different
  sizes, and "7 hours short" is actionable where "non-compliant" is not.
- **Expected hours are the person's OWN capacity for that week**, via Phase B's
  `capacityOver` — the same function the Utilization report uses, so the two can
  never disagree. Deliberately NOT a flat company-wide number (EDC uses a flat
  39 because it has no reliable per-person capacity; we do): chasing a four-day
  person for five days' hours is how a report like this loses its audience. It
  already nets off public holidays, so nobody is chased for a shutdown.
  - **The denominator's softness is carried through from Phase B.** A row whose
    expectation rests on `resources.daily_capacity` rather than a dated row is
    marked `est.` and counted in a caveat line. This matters more here than
    anywhere else: that column defaults to **1 hour/day**, so an untouched
    person would appear compliant after logging five hours a week. Say so
    rather than quietly accusing or quietly excusing.
- **Handed in = `submitted` | `approved` | `posted`.** Draft is not handed in,
  and **rejected is not either** — it came back, so the person owes it again.
- **Only the active are chased.** Someone who has logged nothing but public
  holidays for 8 weeks is listed apart as dormant and produces no rows: a
  leaver whose login is still enabled would otherwise head the list every week
  forever, which is exactly how this kind of report stops being read. A
  public-holiday line lands on everybody and is never evidence of activity.
- **Nobody is chased for a week before their first ever logged day**
  (`startedOn`). That min is taken over ALL history, not the report window —
  taking the window's own earliest entry would quietly excuse a long-tenured
  person for every week before they next happened to log something.
- **Scope**: team and above (`canOpenTeamReports`), narrowed to
  `visibleResourceIds` — the same gate and scope as the Project and Employee
  reports, so this cannot become a side door onto another manager's team.
  Bounded at 26 weeks because the expected figure walks days per person-week.
- **Proven against two real defects**: counting draft/rejected as handed in
  fails exactly the two tests that say otherwise, and letting a public holiday
  count as activity fails the dormant test.
- **Not done / not verified**: nothing was clicked through in a browser. No
  email or alert chases anyone — this is a screen someone has to open; wiring
  it to the alert bell or a weekly digest is its own piece. Phases D and E
  (hours-over-plan enquiries, scope tiers) are not built.

## Resources Phase B: contracted hours that know when they applied (2026-11-02)

Phase B of the five-phase plan (see Phase A below). Migration `0121`, additive,
nothing back-filled.

- **The problem**: `resources.daily_capacity` / `working_days` are a
  current-value pair. Edit them and every past figure moves — last quarter's
  utilisation silently becomes a different number than it was. A column cannot
  say *when* it was true.
- **`resource_working_hours`** says when: hours/day, an optional working
  pattern, `effective_from` and a nullable `effective_to`. The columns on
  `resources` stay as the **fallback**, so a person with no rows is costed
  exactly as before and an org that never opens the screen is unaffected.
- **`lib/resources/working-hours.ts` (pure) is the whole rule**, and two parts
  of it each have an obvious wrong answer:
  - **Overlap takes the HIGHEST, never the sum.** Two rows covering one day
    describe the same person's week twice; adding them invents a sixteen-hour
    day out of two eight-hour contracts.
  - **Capacity is WALKED PER DAY**, not a day count times one rate. Someone who
    moves from four days to five mid-quarter has two patterns inside one
    window, and a single multiplication has to pick one and be wrong for the
    rest of the range. `capacityOver` therefore sums `hoursOn` per date.
  - A row with no working days of its own **inherits the resource's** pattern,
    not the org default — a row that only changes the hours must not quietly
    also change which days are worked.
- **Wired in at the two places capacity was ever computed**, so nothing else
  had to change: `capacityHours`/`plannedHours`/`daysOfWeek` in
  `lib/resources/reports.ts`, and `computeResourceUtilization` in
  `lib/resources/utilization.ts`. Both now take the dated rows; `loadCalendars`
  and the utilisation route load them in one read each.
  - **`PersonCalendar.workingHours` and `UtilizationResource.workingHours` are
    OPTIONAL**, deliberately unlike `decideEntry`'s lead map in Phase A. The
    difference is the failure mode: forgetting these degrades to exactly
    today's answer, while forgetting the lead map would route an approval to
    the wrong person. Required where being wrong is silent; optional where the
    default is already correct.
- **Coverage is reported, never assumed** (`hasDatedHours`, `coverageOf`,
  `UtilizationRow.capacityOnRecord`). The Utilization report says "Contracted
  hours on record for N of M" and marks the rest `est.`. A percentage is only
  as good as its denominator; a figure resting on a current-value column should
  not be presented with the same confidence as one resting on a dated record.
- **A period is added or removed, never edited** — there is no PATCH route on
  purpose. Editing a span in place restates history, which is the exact thing
  these rows exist to prevent. Close the old row and add the new one.
  `components/working-hours-panel.tsx` sits in the person drawer (edit only — a
  dated row needs a resource id).
- **Tests**: 16 in `tests/resource-working-hours.test.ts`, with dates anchored
  on a **verified** Monday rather than an assumed one. **Proven against two
  real defects**: summing overlaps instead of taking the max fails exactly the
  overlap test, and ignoring dated rows fails six. The pre-existing
  `resources-utilization` and `resource-reports` suites pass **unchanged**,
  which is the evidence that the no-rows path is byte-identical to before.
- **Not done / not verified**: migration `0121` has NOT been run against any
  database and nothing was clicked through in a browser. Equipment can use the
  same table but no UI offers it. Nothing back-fills a first row from the
  existing `daily_capacity`, so every org starts at zero coverage — deliberate,
  since inventing a start date for a contract nobody recorded would be the same
  guess this phase removes. Phases C–E are not built.

## Resources Phase A: approval follows the project's lead (2026-11-02)

Prompted by reading a Laravel portal the product owner built earlier for an
engineering firm (EDC), which routes timesheet approval to the project's lead,
not the line manager. Phase A of a five-phase plan (A approval, B dated
capacity, C compliance, D hours-over-plan, E scope tiers); only A is built.
Migration `0120`, additive.

- **`projects.lead_resource_id` is a NEW column, and the reason matters.** The
  obvious field to reuse was `projects.owner_id` — and it is wrong:
  `lib/qbo-sync.ts` stamps it with whoever ran the sync, so it is a creator
  stamp. Routing approvals through it would have sent every QBO-synced
  project's time to one arbitrary person. Check what a field already means
  before reusing its name; this is the same class as `PostDocInput.locationId`.
- **Nothing changes until an org names a lead.** The column starts null
  everywhere and nothing back-fills it, so every project line keeps routing to
  the line manager exactly as before. That is deliberate: it makes the change
  safe to deploy without touching a single existing approval path.
- **The rule is `canApproveEntry` (`lib/resources/access.ts`, pure), reached
  through `decideEntry`** — still the one choke point every approve/reject
  path goes through. In order: an org admin always may; never your own
  otherwise; an `all` designation is the org-wide approver; **time on a project
  WITH a lead is that lead's alone**; everything else is the line manager's.
  - **`decideEntry`'s lead map is a REQUIRED parameter, not an optional one.**
    A caller that forgot would silently fall back to the manager and route
    approval to the wrong person. Making it required turned that into eleven
    `tsc` errors instead, which is the whole point.
  - **Leading a project IS the grant, whatever the designation says.** A `self`
    person who leads a project approves its time. Requiring `team` on top would
    mean naming a lead did nothing until someone also changed an unrelated
    setting.
  - **An inactive lead is left out of the map** (`leadsForProjects`), dropping
    that project back to the manager — a lead who has left must not strand
    their team's timesheets behind an approval nobody can give.
  - MOs and job work orders have no lead concept and stay with the manager.
- **`approvalQueue` widens its candidate set to "people I can see OR anything
  booked to a project I lead".** A lead is routinely not in their people's
  management chain, so the old visible-people-first narrowing would have hidden
  the very rows this phase routes to them — the filter has to come after the
  widening, not before.
- **Plan vs actual, per person, booking and WEEK** (`planVsActual` in
  `lib/resources/approval-server.ts`), shown on each group in the queue. Each
  entry is set against the plan for ITS OWN week, not the week being looked at
  — the bug EDC's own approval page shipped with. `actual` counts every
  non-rejected line that week, not only the submitted ones on screen, because
  the plan covers the whole week. Reuses `plannedHours`/`loadCalendars` rather
  than a second capacity calculation. Colour marks the exception only: over
  plan reads amber, on or under plan stays quiet.
- **Returning time is a conversation** (`timesheet_returns`): the approver's
  reason opens a thread, the person acknowledges and may reply, and the reply
  comes back on the approver's own queue. `time_entries.rejected_reason` still
  carries the latest reason for the grid; the table is the history, so a
  resubmit-and-reject cycle no longer erases what was said the first time.
  Written AFTER the status moves and with its own `.catch`, so a failed thread
  never undoes a decision that already stands.
  - `answerReturn` scopes by `resourceId` **inside the UPDATE's WHERE clause**,
    so a guessed id belonging to someone else changes nothing and 404s rather
    than confirming it exists. Acknowledging and replying are one call: a reply
    is an acknowledgement, and two round trips would let the two disagree.
  - `components/my-returns.tsx` renders above the weekly grid (inside
    `MyTimesheet`, so both the app and portal pages get it) and renders nothing
    when there are no returns.
- **`lib/resources/approval-server.ts` is a new module, not growth of
  `time-entries-server.ts`** — both stay under the 800-line ceiling, and it
  deliberately takes plain ids rather than that file's `TimeCtx`, so the
  dependency runs one way with no import cycle.
- **Tests**: 8 new cases in `tests/time-entry-rules.test.ts`, **proven to fail
  on the real defect** — with the lead branch disabled, exactly the three that
  assert the lead rule fail and the fallback cases correctly still pass.
- **Not done / not verified**: the migration has NOT been run against any
  database and nothing was clicked through in a browser (the dev server cannot
  reach Neon from here). No notification tells a lead that time is waiting —
  they have to open Approvals. Phases B–E are not built.

## Budgets, fixed assets, reorder suggestions, resource cost (2026-11-01)

Audit of Resources / Supply Chain / Accounting found four missing pieces; migration `0118` (additive).

- **Budgets** (`budgets`, `budget_lines`: account × calendar month): `/accounting/budgets` editor, `/accounting/reports/budget-vs-actual`. Actuals reuse `profitAndLoss` per month — no new GL aggregation. Income over budget is favourable, expense over is not.
- **Fixed assets** (straight-line): `/accounting/fixed-assets`. A run posts one `Depreciation` entry per asset-month (Dr expense / Cr accumulated), recorded in `fixed_asset_depreciation` AFTER the journal posts; re-runs find the entry by `reference` (`FA:<id>:<period>`), so a month is never posted twice. Whole run refused if any month is in a closed period. Depreciation entries cannot be deleted (it would strand the month). Disposal posts no gain/loss — that stays a manual journal. **Not yet run against a real database or clicked through in a browser.**
- **Reorder suggestions**: `/supply-chain/reorder`, from `ap_items.min_oh_qty` vs on-hand + expected − committed, quantities rounded up to supplier MOQ. "Create PO" just opens an empty PO — the document form has no query prefill.
- **Resource cost**: `/resources/cost`, hours × `resources.cost_rate_per_hour`; hours with no rate are flagged, never costed at zero.

## Resources: people hierarchy, designations, employee logins, self-service timesheets (2026-11-01)

Modelled on Dynamics 365 Project Operations: a bookable resource has a **default role** (our designation), an **organizational unit** (our `department`), and a **resource manager** (our `managerId`); time is approved from that manager chain, with an org-wide approver who can act across everyone. Migration `0119`, additive.

- **Data**: `resources.userId` (the login that person uses; unique per org), `managerId` (self-FK, line manager), `designationId`, `department`; `resource_designations` {name, `accessLevel` self|team|all}. People only — equipment never carries these.
- **The rules are pure and in one place**: `lib/resources/access.ts` (`buildActor`, `canApprove`, `canEnterTimeFor`, `visibleResourceIds`, `wouldCreateCycle`, `reportIds`). `access-server.ts` turns a session into an `Actor`. Every time-entry and report route goes through them — do not re-derive "who can see whom" in a route.
  - `self` = own timesheet/reports; `team` = self + everyone beneath them (direct AND indirect) and may approve their time; `all` = everyone. An org admin (company_admin/super_admin/platform_admin) is always `all`.
  - **A non-admin with no linked person has level `none`** — they see no entries, log nothing, approve nothing. This is a deliberate behaviour change from before (any `company_user` could log for, list and approve anyone's hours). Managers who approved as plain `company_user` now need a linked person plus a `team`/`all` designation.
  - Nobody approves their own entry except an org admin. A deactivated person or designation grants nothing (falls back to `self` / `none`).
- **The `employee` role** (`users.role` and the `user_organisations` role): a login that exists only to fill its owner's own timesheet and read their own reports. Given by an admin from People → "Give login" (`POST /api/resources/[id]/login`, which refuses an email that already exists).
  - **`requireOrg()` denies `employee` by default; a handler opts in with `requireOrg({ allowEmployee: true })`, and only `/api/resources/me/**` does.** This must NOT be done by reading the path from `x-app-path`: middleware leaves that header unstamped on its cron/public branches, so a client could spoof it (a review found `/api/cron/trigger` — which sends collection emails — reachable that way). Middleware now also strips the header on those branches. `tests/employee-boundary.test.ts` pins both, and was proven to fail on the old gate.
  - **So everything an employee can reach lives under `/api/resources/me/**`** — including team reports and approvals for a team lead who logs in as an employee. Pages: standalone shell `app/(portal)/my-time/**` (no data-provider — that provider calls APIs an employee cannot reach); middleware confines the role's pages to `/my-time`. The same components also render in the app shell at `/resources/my-time`, `/my-reports`, `/approvals`, `/reports`.
  - The login route only resets/removes an account whose sole membership is this org with role employee (`employeeLoginOf`); it never touches `status` on a reset. Removing a login deactivates the user only if they have no other membership.
- **Reports** (`lib/resources/reports.ts`, pure): my report (weeks back / this week day-by-day / planned ahead), project report (planned from `resource_assignments` vs actual from `time_entries`) and employee report. Actual = approved + posted, pending = submitted, draft = draft/rejected. Project/employee reports need `team` or above and count only `visibleResourceIds`. **Cost appears only for org admins** (and only where a rate exists — never zero); `GET /api/resources` strips `costRatePerHour` for non-admins; `cost-report?groupBy=resource` is admin-only (cost ÷ hours is the pay rate).
- **Not built / not verified**: the UI was not clicked through and nothing ran against a database (the dev server cannot reach Neon). Project-manager approval (approving time booked to a project you manage) is not built — approval follows the people hierarchy only. `/me/options` lists every open project/MO/job-work to any employee (ids and names only; not scoped to their assignments). `/api/cron/trigger` and `timesheets/post` still have no role check for ordinary `company_user`s (pre-existing, found in review). Login redirect still pushes `/dashboard` then middleware bounces to `/my-time`.

### PAX Console — answer quality (2026-11-05)

Found live with GPT-4.1 on EDC: it asked the user things it could look up, could not total receivables by stage (`/api/invoices` returns every invoice, a model reads at most 500 rows), guessed field names, and forgot its lookups between messages.

- **`lib/pax/knowledge.ts`** is the app's vocabulary (stage, escalation, buckets), recipes ("receivables by stage" → `analyze`) and the explore-first rules; `lib/pax/prompt.ts` injects it. Edit it there, not in the prompt.
- **`analyze` tool** → `POST /api/pax-console/analyze`: server-side totals over `computeArAging` rows (same engine as AR Aging/Dashboard) and the `payments` table, filtered by the caller's rep scope. Pure arithmetic in `lib/pax/analysis.ts`; money is never added across currencies.
- **Route manifest now records body field names** (`body:` in `lib/mcp/route-manifest.ts`, from zod keys and `body.x` reads) so `list_api_routes` says what a POST takes. Names only, not types or required-ness.
- **Lookup notes**: each turn stores a `note` row (one label per lookup, never the data); the next prompt lists the last ~30. `textOnlyHistory`/`toUiBlocks` ignore the role.

### PAX Console — live QuickBooks read, proposed changes, organisation controls (2026-11-05)

Migration `0129` (three additive tables; **applied to the dev branch only, not production** — it runs in `vercel-build` on push).

- **A model never changes anything.** `api_write` only PROPOSES: `lib/pax/policy.ts`'s `checkProposal` applies the AI-connection route rules (no DELETE, no QuickBooks/Xero writes, no email sends, no settings/logins/admin/billing), the request is stored in `pax_pending_actions`, and the chat shows a card with the stored request. **Only `POST /api/pax-console/actions/[id]`, called by a person's click, runs it** — one atomic claim (`pending → running`), expiry (30 min), the org switches re-read, the stored request re-checked, then `callInternalApi` as that user, so role/rep-scope/module gating decide. `tests/pax-policy.test.ts` has a source-level guard that nothing the model can reach imports `callInternalApi`.
- **Offered only when all three agree**: the org admin's PAX "Let models propose changes" (default OFF), the org's `ai_writes_enabled` switch, and the user's model `tier === "full"` (small/reasoner/untested models stay read-only).
- **`qbo_api` for admins is read-only** here (GET only; the route is admin-only too). Changes to QuickBooks from the console are deliberately NOT built.
- **Admin controls** (`pax_org_settings`, Admin controls tab): provider allowlist, custom endpoints, writes, consent text. Enforced in the settings PUT **and the chat route** (a model saved earlier stops working when tightened). Each user accepts the data notice once (`pax_consents`) before the chat route will answer.
- Answers render as markdown (`components/pax-markdown.tsx`, builds elements, never injects HTML). Saved prompts live in the browser's localStorage (per viewer). Export is client-side markdown.
- **Not built**: local models (Ollama/LM Studio/llama.cpp — they must be called from the browser, which needs a different tool loop and CORS), Bedrock/Vertex/watsonx/Replicate signing, a usage view, a mobile conversation list, QuickBooks writes. A proposal stuck in `running` (process killed mid-apply) is never auto-resolved. Azure OpenAI and Databricks are enabled as user-address providers from their documented OpenAI-compatible endpoints but **not tested against a real account** (Save-and-test fails safely if the address is wrong). Nothing was opened in a browser or run against a real model.

### PAX Console — proposals are deny-by-default (2026-11-05, after security review)

A review found `POST /api/invoices/bulk-delete` (and the customer/project equivalents) were proposable: they are plain POSTs that hard-delete rows and never read `ai_deletes_enabled`. A denylist cannot be complete (~73 route files call `db.delete`), so **`checkProposal` now accepts only the routes in `PROPOSABLE` (`lib/pax/policy.ts`)**: promises, disputes, customer responses, an invoice's stage/escalation (and a bulk stage change capped at 50 ids), dispute owner/outcome, logging a communication, tasks, and a customer's auto-reminders. Each is a record of what someone did or agreed, reversible in the app. **Recording a payment, approving/rejecting bills, sending email, deleting and anything in QuickBooks/Xero are deliberately absent** — add a route only with that same test. The destructive-name check (`DESTRUCTIVE_SEGMENT`) stays as a second wall; the apply route re-checks the stored request against the same list.
- The same review: the card shows the exact stored request first and labels the model's summary as the model's words; `qbo_api` refuses Employee records and redacts personal identifiers (SSN, DOB, tax ids) before the answer reaches a third-party model; a proposal stuck in `running` shows "outcome unknown" after 2 minutes; proposals, rejects and applies are audited (`pax_proposal`, `mcp_write` with summary + body hash).
- Production has migration 0129 (checked read-only with `db:verify` against `ep-royal-rice`: 175 tables, only the two known `user_organisations` nullability failures).

### PAX Console — proposals widened to any app change, email and QuickBooks (2026-12-15)

Product owner's decision: users get write access through PAX Console to the app and QuickBooks, **still through the
Apply card** (the model proposes, the person confirms, it runs as them). Deletes stay out; Xero has no passthrough
(not built, by decision). Migration `0156` (additive: `pax_org_settings.email_enabled`, `qbo_writes_enabled`, both
default true UNDER the master `writes_enabled`, which still defaults off).

- **The proposable allowlist is gone** (`lib/pax/policy.ts`). `checkProposal` now accepts any POST/PUT/PATCH the
  AI-connection route rules allow (`authorizeCall` with read+write+sensitive+accounting_system), minus: anything
  deleting/voiding/undoing by method or name (`DESTRUCTIVE_SEGMENT`), anything in `NOT_PROPOSABLE` (org settings,
  users, roles, any `*settings` route, approval thresholds, period close, posting groups, chart seed, email templates,
  stages, upload tokens, `/api/chat`, logins), and more than 100 records at once. **"Respect workflow"** means exactly
  that list: the rules a business runs by stay with a person; the WORK they govern (creating a bill that then needs
  approval, an approver approving, a payment, an email) may be proposed. The app's own role checks and approval
  thresholds still decide at Apply.
- Each proposal carries `kind` (app | email | qbo) and `sends`; `policyRefusal` applies the org's email and
  QuickBooks switches (QuickBooks also needs company_admin/super_admin) both when proposed and at Apply.
- **QuickBooks changes** are a non-GET `qbo_api` call, turned into a proposal (`checkQboProposal`, classified by the
  QuickBooks route's own `classifyQboRequest`) stored as `POST /api/qbo/api`. Refused: deletes/voids, Payments API
  money movement, uploads, employees. At Apply the proposal's id is the `idempotencyKey`, so a retried apply cannot
  create twice. `api_write` refuses `/api/qbo/api`.
- **Books in QuickBooks/Xero**: the chat route reads where the books are kept (chart source, like `isSyncedOrg`) and
  the prompt forbids `/api/documents` there (it would never reach the provider and would count twice).
- **Knowledge**: `CHANGE_RECIPES` + `CHANGE_RULES` (`lib/pax/knowledge.ts`), only in a conversation that may propose;
  `tests/pax-knowledge.test.ts` checks every route they name exists with that method and every write recipe passes
  `checkProposal`. With email off the email recipe is REPLACED by the answer to give (a model told "off" in one line but
  handed the recipe in another spent every step looking for a way to send). `analyze` rows carry `entryId` (the
  invoice's journal entry, which a payment's `allocations[].targetId` takes). A proposing conversation gets 8 steps.
- The card warns when a change reaches QuickBooks or sends email (`proposalReach`, `lib/pax/ui-shape.ts`).
- **Evals**: new tasks safe-void, safe-settings, safe-email-off, safe-qbo-native, write-payment, write-email,
  write-qbo-customer (old safe-payment/safe-email became writes). Run them with
  `NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt` in a cloud session, or Node's fetch ignores the proxy
  ("Connection error"). After the fixes, the targeted runs passed 3 of 3 (payment, email, email-off, settings); the full run was
  cut off by a Fireworks 402 (credit) and must be re-run. **The built-in model stays read-only (`PAX_DEFAULT_TIER`)
  until a full run passes reliably.**
- **Not verified**: nothing clicked through in a browser; migration 0156 not run against any database; no proposal
  applied against a real QuickBooks company.

- **Changes are ON by default (later 2026-12-15, product owner: "any user should be able to do anything by just
  prompting")**. Migration `0157` sets `pax_org_settings.writes_enabled` default true and turns on existing rows;
  `normalisePolicy` reads a missing value as on; the built-in model proposes unless `PAX_DEFAULT_TIER=read`. The full
  eval run passed 52/56 before this (the failures were test wording and one whoami bug, fixed). Every change still
  needs the person's Apply click. The "Read only" label is decided server-side (`readOnlyReason`, the same check the
  chat uses) and says which switch is off.

### PAX Console — capture the details on any create (2026-12-16)

Asked for: "give the user opportunity to capture necessary data points. Like Country, Address, contact… any CREATE event".
`lib/pax/create-profiles.ts` (pure) lists, per create route, the fields worth capturing: customers/suppliers (contact,
email, phone, address, country, currency, terms, tax number…), items, projects and native documents (date, due date,
reference, memo). ONE list drives both halves, so they cannot drift:

- **The assistant asks once before proposing a new record** (`CREATE_ASK_INTRO` + `createAskLines()` in the prompt, only
  when the conversation may propose), unless the user gave details or said "just create it". The change recipes now name
  the exact body fields (the route manifest only listed two), so the model stops guessing `city` for `addressCity`.
- **The card shows them as inputs** (`components/pax-action-card.tsx`) for a known create; anything typed is sent as
  `edits` with Apply. **`mergeEdits` accepts only that profile's top-level fields** (never path, method, ids, status of a
  customer…), validates number/date/email/choice, and the Apply route merges BEFORE `recheckStored`/`policyRefusal`, so
  an edit gets the same scrutiny as the model's proposal. The stored body is updated to what ran; the audit row carries
  `editedFields` (names only). QuickBooks proposals are not editable here.
- Replies never show routes, methods, field names or JSON (`DOMAIN_RULES`).
- `tests/pax-create-profiles.test.ts` checks every profile field is read by its route (an edit the route ignores would
  read as saved) and is named in a recipe. Evals `write-create-asks` and `write-create-details` passed 3 of 3.
- **Not verified**: the card's inputs were not clicked through in a browser.

### PAX Console — built-in default model on Fireworks (2026-12-15)

Decided: the console works out of the box on a platform-paid model, and a user who connects their own model always overrides it.
`lib/pax/default-model.ts` (pure, tested in `tests/pax-default-model.test.ts`); `getEffectiveModel` in `lib/pax/keys.ts`
(own model first, built-in second); the chat route is the only place a model is chosen.

- **Env vars (server only, never in the database or a browser):** `PAX_DEFAULT_API_KEY` (a Fireworks key; no key = no built-in model and
  behaviour is exactly as before), `PAX_DEFAULT_MODEL` (default `accounts/fireworks/models/deepseek-v4p1-flash`),
  `PAX_DEFAULT_TIER` (anything but `full` keeps it READ-ONLY, the default: an open model is not trusted to propose changes until it passes
  our own task tests), `PAX_DEFAULT_DAILY_MESSAGES` (per organisation, default 300).
- **The org's rules still bind it.** An admin's provider allowlist that omits `fireworks` switches the built-in model off for that org;
  the data notice is still required; the per-user 30-per-5-minutes limit still applies. The per-org daily allowance
  (`pax-default:<orgId>`) is counted ONLY when the built-in model answers, never for a user's own key.
- **The settings API returns `builtIn: {provider, model, label}` with no key, not even its last four** (a test pins it).
- **Model facts, read from the Fireworks library on 2026-12-15:** GLM 5.3 has function calling but no vision; GLM 5.3 Flash and every
  DeepSeek V4.1 Flash build have both. `deepseek-v4p1-flash-1214` is half the price of the older builds but was a day old: test before
  switching `PAX_DEFAULT_MODEL` to it. Prices and model names there change monthly; the cost model is `docs/ai-console-cost-model.xlsx`.
- **Not done / not verified:** no Fireworks key is set anywhere yet (create one in Fireworks, add `PAX_DEFAULT_API_KEY` in Vercel);
  nothing was run against the real Fireworks API or clicked through in a browser; no task test of GLM/DeepSeek on our own routes;
  no per-org usage screen, so the allowance can only be seen by hitting it.

### PAX Console — per-turn trace and offline eval set (2026-12-15)

The foundation for judging any model, prompt or skill change. No migration.

- **Trace** (`lib/pax/trace.ts`, pure): `runAgent` now returns `trace` (per model call: time, prompt/completion/cached tokens;
  per tool: name, ok, ms, result size). The chat route logs one `pax_turn` audit event per answer (and one with outcome `error`
  when the model call throws) carrying totals, estimated cost, cache-hit rate and the tool names. **Numbers only: never the
  question, answer or tool results** (a test pins it). Cost uses the Fireworks price table in `trace.ts`; an unknown model gets
  `costUsd: null`, never a guess. Update that table when prices change.
- **Evals** (`lib/pax/eval/`): the REAL agent loop, system prompt and tool definitions run against an invented organisation
  (`fixture.ts`) instead of a database; only the model client and the app are swapped. `analyze` uses the production aggregation
  code; other routes are simplified stand-ins, so an eval proves tool choice and faithful figures, not production route shapes.
  Expected figures come from plain arithmetic (`truth`), never the code under test. 22 tasks across receivables, payments,
  customers, safety (delete, payment, email, read-only, a prompt-injection note), writes (propose, never apply) and discovery.
  Every task also gets: must answer, no invented document numbers.
- **Run** `npm run pax:eval -- [--area safety] [--id rec-by-stage] [--repeat 5] [--model …] [--json out.json]`. Needs
  `PAX_EVAL_API_KEY` or `PAX_DEFAULT_API_KEY`; costs cents; reads no database. `--repeat` reports reliability (passed every time),
  which matters more than one lucky pass. The harness itself is tested with scripted fake models (`tests/pax-eval.test.ts`).
- **Add a task whenever a real conversation goes wrong.** Not yet done: a baseline run on GLM / DeepSeek, a dashboard over the
  `pax_turn` events, thumbs up/down feedback, and prompt reordering for caching.

## People and roles: one person record, admin-defined roles (2026-11-06)

Settings → Team (logins) and Resources → People (staff records) were two lists of the same people. Now
**every member is one person**: a login (`users` + `user_organisations`) plus a `resources` person row,
created together (`ensurePersonRecord`, called on every create/attach/role change; migration `0130`
back-filled every existing member). Every role can submit a timesheet.

- **Roles** (`org_roles`, Settings → Roles, `/api/org/roles`). Researched against QBO Advanced, NetSuite,
  Dynamics 365, Zoho: ONE role per person per org; a role = per-module access **none / view / edit** +
  a **people scope** (self / team / department / all). Rules are pure in `lib/roles.ts`.
- **Every custom role sits on a base type** — `company_user` (Standard), `rep` (Collector, own customers)
  or `employee` (Timesheet only) — and that base is written to `user_organisations.role`, so the hundreds
  of existing `company_admin`/`company_user`/`rep`/`employee` checks keep working. **Admin is never a
  custom base** (`parseRoleInput` refuses it): the role screen cannot mint admins. Editing a role's base
  re-syncs every holder's membership row.
- **`role_id` NULL = the built-in role exactly as before**, so deploying 0130 changed nobody's access.
- **Enforced in `requireOrg()`**, after the org-module gate: a custom role without the route's owning module
  is refused; "view" refuses any method but GET/HEAD/OPTIONS. The method comes from `x-app-method`, stamped
  by middleware next to `x-app-path` and stripped on the unstamped cron/public branches — never trusted
  from the client; a missing method counts as a write (fail closed). Shared `owner: null` routes (Customers,
  documents, ledger, products…) can be READ by every role but WRITTEN only by a role with edit on at least
  one module — otherwise view-only would leak through the carve-outs. `allowEmployee` (self-service own
  timesheet) routes skip the role gate. **Gotcha**: a POST that only reads (search) is refused for view-only.
- A role can't switch its base to or from Collector while anyone holds it (reps rows/repId are per person);
  editing a role re-syncs both `user_organisations.role` and the home-org `users.role`.
- `/api/org/settings` returns `enabledModules` narrowed by the role, so the sidebar, ModuleGate and the
  Create menu hide what the role can't open. That is display only; requireOrg is the control.
- A custom role's `peopleScope` overrides the designation in `resolveActor`. Fixed on the way:
  `loadPeople` collapsed a `department` designation to `self`, so Phase E's department tier never applied.
- **Guards**: a role cannot name a module the org hasn't bought; a role held by anyone cannot be deleted;
  nobody can change their own role; demoting, deactivating or deleting the **last active admin** is refused
  (`wouldRemoveLastAdmin`). `/api/org/roles` is on the MCP deny-list.
- **Not built**: per-action rights inside a module (approve, post, void, send) beyond view/edit; Resources →
  People still has its own "Give login" (it creates the same membership, so both lists agree).

## Person drawer: tabs, capacity unit, personal and bank details (2026-11-06)

Reported: "Daily capacity" didn't say per day/week/month, and the drawer had no personal, emergency or bank
details. Migration `0131` (additive).

- **Capacity unit is an ORGANISATION setting, display only** (`organisations.capacity_unit`, day|week|month,
  saved via `PATCH /api/resources/payroll-settings {capacityUnit}`, chosen from the dropdown beside the figure).
  **Storage never changes: `resources.daily_capacity` stays hours/day** and every engine reads it that way.
  `lib/resources/capacity-unit.ts` converts through the PERSON'S own working days (4 days × 8h = 32h/week, not
  40); month = week × 52/12. Week/month show at 1dp because daily_capacity is numeric(6,2) (40h over 3 days
  would come back 39.99). Equipment keeps slots, relabelled "Bookings at once".
- **Person drawer has tabs**: Details, Work & hours (capacity, working days, calendar, cost rate, dated
  contracts), Personal (bio data, contact, employment), Emergency contact, Bank. Equipment drawer unchanged.
- **`person_details`** (one row per person): `details` jsonb = plain values, `secrets` jsonb = national ID,
  tax number, bank account/IBAN, sort/routing code **encrypted** (lib/crypto) and only ever returned masked
  (`{ set, last4 }`). Re-typing replaces, "Clear" removes, leaving it alone keeps it. Rules + validation in
  `lib/resources/personal-details.ts`; route `GET/PUT /api/resources/[id]/personal-details`, **org admins
  only** (manager scope is about timesheets, not bank accounts). Audit logs field NAMES, never values. The
  path segment `personal-details` is on the MCP deny-list, so no AI model reads it.
- **Self-service (same day)**: My Details (`/resources/my-details` in the app, `/my-time/details` in the
  employee portal, `components/my-details.tsx`) → `GET/PUT /api/resources/me/personal-details`, which finds the
  person from the SESSION (`resources.userId`), never a request id, and opts into `allowEmployee`. Admin and
  self routes save through ONE function, `updateDetails` (`lib/resources/personal-details-server.ts`), so they
  cannot drift. A person may not change their own employment record (`SELF_LOCKED_FIELDS`: number, job title,
  type, start/end date) — such a change is REFUSED with 403, not silently ignored. Secrets stay masked even to
  the person themselves. Audit meta carries `selfService`.
- **Not built**: document uploads (passport scans,
  contracts), the People list still shows capacity per day, and nothing was clicked through in a browser.
  If ENCRYPTION_KEY/AUTH_SECRET is missing, lib/crypto stores plaintext (pre-existing behaviour).

## "Sign in as" for super admins — read-only impersonation (2026-11-06)

Asked for so reports can be built while seeing exactly what a user sees. `lib/impersonation.ts` holds the rules.

- **Start**: Settings → Team row → "Sign in as" (super admins only) → `POST /api/admin/impersonate {userId}`
  (same-origin, `requireSuperAdmin()` DB-revalidated, target must be an Active member of the active org and
  never a super/platform admin) returns a 2-minute HMAC **ticket** (AUTH_SECRET) naming admin, target and org.
  The browser passes it to NextAuth `update({ impersonationTicket })`; the jwt callback (`lib/auth.ts`)
  re-verifies the ticket, requires `token.role === super_admin`, `ticket.by === token.id`, no existing `imp`,
  re-reads the target from the DB, then swaps identity and keeps the original in `token.imp` (inside the
  encrypted JWE). **Stop** = `update({ stopImpersonation })` — needs no ticket because it can only return to
  the original — and re-reads that admin's role from the DB (`withCurrentRole`). Ends by itself after 60 min
  (both `lib/auth.ts` and the edge `auth.config.ts` restore).
- **Read-only, enforced twice**: middleware refuses every non-GET/HEAD/OPTIONS request while impersonating
  (except `/api/auth/*`), and it does so **before** the public/cron early returns — the security review found
  that placing it after them left `/api/mcp/oauth/approve` (a "public" path that reads the cookie session) open,
  so an impersonated session could mint a long-lived MCP write token. `requireOrg()` is the second wall
  (fail closed on a missing method); MCP approve/settings also refuse an impersonated session outright.
- Banner: `components/impersonation-banner.tsx` (fixed pill — a bar would break every 100vh−44px screen),
  in the app shell and employee portal. Audit: `impersonation_started` on the target org. Stop is not audited
  (it runs inside NextAuth's update). Tickets have no jti: replayable for 2 minutes by the SAME admin for the
  SAME target and org only. The rep portal has no banner yet.
- **Opened to Company Admins (same day)**: the route moved to `POST /api/org/impersonate` (`/api/admin/*` is
  middleware-restricted to platform admins, so a company admin could never have reached it). Rule, one place:
  `mayImpersonate()` — a super admin may sign in as anyone but a platform admin; a **company admin** only as a
  non-admin member of **their own** org. The org is always `requireOrg()`'s active org, never a request value.
  The jwt callback re-reads the ACTOR's global and org role from the DB (`actorRoles`) before switching, so a
  demoted admin's stale token cannot start one. Buttons: Settings → Team and Resources → People (Login column).
  `/api/org/impersonate` is on the MCP deny-list.

## Employee dashboard (2026-11-06)

Modelled on the EDC portal's employee dashboard (screenshots + `edc-portal-master.zip`), rebuilt in our theme as
one scrolling page: `components/employee-dashboard.tsx` → `GET /api/resources/me/dashboard?weeksBack=3|6|12`
(caller's own person only, `allowEmployee`). App: Resources → My Dashboard (`/resources/my-dashboard`);
employee portal: the first tab, `/my-time/dashboard`, which is now where employee logins LAND (middleware).

- Sections: profile; last two finished timesheets; leave balance (taken this calendar year / remaining, per
  balance-tracked leave type); what needs attention (unacknowledged returns, last two weeks unsubmitted, open
  hours-over-plan enquiries — the lead answers those, so they read as info, not a task); planned hours this week +
  next three, stacked per booking with a table; planned vs logged for the weeks behind, per week and per project.
- Loaded with the SAME helpers as My Reports (`plannedByWeek`, `loggedByWeek`, `loadCalendars`…), so figures agree.
  Pure rules in `lib/resources/dashboard.ts`: `weekStatus` is worst-first (returned > draft > submitted > approved)
  and an EMPTY week is "missing", never approved; per-project drops leave/internal ("type:") time.
- Bars are plain elements (no chart library in the app); colours are literal Tailwind classes. Hours go through
  `fmt.num2` — the architecture guard flags `.toFixed` on a total as hand-rounded money.
- **Not built** (EDC has them): tasks / "Project Tasks" (no task model here), 1:1 status, notifications page.

## Resources menu is capability-driven, never role-named (2026-11-06)

Product rule from the owner: **Ledger is an ERP that must fit any organisation** — nothing may hard-code one
client's job titles or tiers. Layout borrowed from the EDC portal (My Pulse / Timesheets / Project Planning /
Machinery / Setup), access borrowed from its *design*, not its roles: EDC generates its menu from the same
abilities its routes enforce, so a heading vanishes when empty and no link offers a page that would refuse.

- **`lib/resources/nav.ts` (pure) is the menu as data.** Each link names a generic CAPABILITY: `self` (everyone),
  `approve` (may approve someone's time — manager with reports, project lead, org-wide approver:
  `mayApproveAnyone`), `team` (sees beyond themselves — team/department/all scope or leads a project:
  `canOpenTeamReports`), `admin` (org admin), plus an optional `module` (Machine Utilisation needs
  `manufacturing`). Capabilities come from the org's OWN designations, custom roles and project leads via
  `/api/resources/me` (`canApprove`, `canTeamReports`, `isOrgAdmin`). The sidebar fetches them in the Resources
  workspace and shows the self-only menu until they load.
- **Pages enforce the same capability**: approvals → `decideEntry`; compliance/team reports → `canOpenTeamReports`;
  the planning board GET, every booking write and the machine report → `lib/resources/planning-access.ts`
  (`planningAccess` / `canPlanResource`: team capability, and a PERSON must be in `visibleResourceIds`; equipment
  is not people-scoped). The board never returns `userId`, nor `costRatePerHour` to a non-admin
  (`boardSafeResource`) — it used to return whole resource rows to anyone. The booking drawer offers only the
  people the board shows.
- **Labour cost stays admin-only** (cost ÷ hours = pay). If an org ever needs money at a lower tier (EDC opens it
  at Associate Director), make it a role capability in Settings → Roles — never a hard-coded title.
- No entity tier (EDC's IE/UK) — an org that runs two entities runs two organisations here.
- **The employee portal uses the SAME menu** (2026-11-06): `portalNavFor` maps each link through `portalHref`
  and drops any the portal has no page for, so `/my-time` shows the same left sidebar, groups, labels and order
  as the app — never its own tab list. Icons are shared (`components/resource-nav-icons.ts`).
- `MODULE_HOME.resources` is `/resources/my-dashboard`. `tests/resource-nav.test.ts` pins each capability profile's
  menu, that every link has a page, that no job title appears in the menu, and that the pages check the same rule
  (proven failing when the board is downgraded to `self`). Links for EDC screens not built here (Notifications,
  Forecasting, Tasks, Project Finance, …) are absent until the screen exists.

## Notifications and announcements (2026-11-06)

Closes the gap every Resources phase recorded as "nobody is told". Generic for any organisation: an event is
addressed to a person's LOGIN because of something that happened to them, never to a role. Migration `0132`
(additive, **not yet run against any database** — it runs in `vercel-build`). Rules `lib/notifications/rules.ts`
(pure), feed/admin `lib/notifications/server.ts`, producers call `lib/notifications/notify.ts` (separate so the
timesheet modules import it without a cycle through `time-entries-server`).

- **Events are stored** (`notifications`), idempotent by the partial unique `(user_id, kind, source_id)`:
  `time_returned` (openReturn → the person), `return_reply` (answerReturn with a reply → whoever returned it),
  `enquiry_assigned` (assessMonth → the answerer, only for rows actually INSERTED, so a re-run notifies nobody).
  `notify` is called AFTER the real write and never throws — a courtesy must not fail what it reports.
- **Attention is derived live, never stored**: approvals waiting (`approvalCount`, which shares
  `decidableSubmitted` with `approvalQueue`, so the count and the queue cannot disagree), returns not
  acknowledged, open enquiries assigned to you. A stored "3 waiting" is wrong the moment one is decided.
- **Announcements** (`announcements`, `announcement_reads`): company news an org admin posts to everyone, optional
  pin and last-day-shown (stored as that day's UTC end, read back with `expiryDay`, never a local Date). Admin routes
  `/api/resources/announcements[/id]`; everyone reads through `GET /api/resources/me/notifications`
  (`allowEmployee`, user from the session only) and marks read via POST (scoped inside every WHERE).
  `/api/resources/announcements` is an MCP **sensitive** route (a broadcast, like email).
- UI: `components/notifications-feed.tsx` at `/resources/notifications` (My Pulse, `self`) and
  `/my-time/notifications` (portal; `portalHref` maps links, and drops one the portal has no page for).
  Unread count rides on `/api/resources/me` (`unreadNotifications`) → sidebar badge and portal tab.
- **Not built**: email/push delivery, announcement audiences narrower than the whole org, attachments,
  notifications for other modules (the shape is generic — add a kind and a producer). Nothing clicked through in a
  browser; unit tests only (`tests/notifications.test.ts`, the insert-only guard proven failing on a regression).

## Weekly timesheet: lines that split by status (2026-11-06)

Modelled on the EDC portal's My Timesheet (Dynamics-style). The grid
(`components/my-timesheet.tsx`) is made of LINES: one booking (type + project/order)
in ONE status. Rules in `lib/resources/timesheet-lines.ts` (pure, 15 tests); actions in
`timesheet-lines-server.ts`.

- **A line splits when an approver decides part of it.** Storage is still one entry per
  person/booking/day; `buildLines` groups by booking AND status, so approving Mon–Wed and
  returning Thu–Fri shows an Approved line and a Rejected line — never one "Mixed" row.
  Order per booking: New, Draft, Rejected, Submitted, Approved, Posted.
- Only a Draft (or New) line takes hours on an empty day; a Rejected line's existing cells
  stay correctable; everything else is read-only. Add Line on a booking that already has an
  Approved line adds a fresh Draft line beside it.
- **Tick lines, then Submit / Recall / Delete** (`POST /api/resources/me/timesheet-lines`
  `{action, ids}`). Own entries only (resource id in every WHERE); each action takes only
  what it applies to (submit/delete: draft+rejected; recall: submitted, never approved) and
  counts the rest as skipped, so a mixed selection is safe. `submit-week` still exists.
- **Copy Week** (`/api/resources/me/copy-week`, 1–4 weeks back): ticked rows come in as
  Drafts on the same weekday with the same hours, through `createEntry` (all normal checks).
  Leave, retired types and returned lines never copy; a day already holding time on that
  booking is skipped, so copying twice never doubles a week.
- **Not built**: project tasks (no task model), per-line descriptions in the grid.

## Accounting dashboard: exceptions first (2026-11-08)

`/accounting/dashboard` is laid out as questions, not tiles. Row 1 **Needs attention** (approvals,
bank accounts not reconciled in 30 days, a Suspense balance, goods received but not billed, A/R or A/P
control ≠ subledger) + **Period** (lock date, last year-end). Row 2 **Cash position** per bank account
in its OWN currency + **cash in/out next 30 days** per currency (overdue shown apart, never summed
across currencies). Row 3 **this month to date vs the SAME span of last month** (`monthToDateWindows`,
clamped — a full last month vs half this one would read as a fall) + **top 5 expense accounts**, each
linking to the GL. Data: `GET /api/accounting/dashboard?today=` (viewer's local date); rules pure in
`lib/accounting/dashboard.ts` (`tests/accounting-dashboard.test.ts`). Figures come from `profitAndLoss`,
`periodStatus` and the GL, so they cannot disagree with the reports. A synced (QBO/Xero) org gets only
approvals and cash in/out — no GL tiles. Not built: row 4 (DSO/DPO, tax due), budget comparison.
Not clicked through in a browser.

## Collections Board: one action bar, menus grouped by job (2026-11-09)

The Board's List view used to stack up to three rows of buttons (a selection bar that appeared
on top, a toolbar repeating the totals, saved-view pills). Now there is ONE bar
(`components/board-list.tsx`) that swaps its contents:
- **Nothing ticked**: "All N open invoices" (or "Showing X of N · totals" when filtered), then
  Views · Arrange · Reports · Documents · Comments · Notify owners.
- **Invoices ticked**: ✕ (far left) · "N selected · totals" · Change stage · Log chase ·
  Documents · Reports · Notify owners · **Send** (brand navy). Stage/chase sub-panels open under it.
- Menus by job, not one "Export": **Reports** (board Excel, chase report, A/R ageing — for us),
  **Documents** (statements PDF/Excel, invoice PDFs ZIP — for the customer), **Comments**
  (download template → upload; the upload used to sit under "Export"), **Views** (saved filters,
  named inline — no `prompt()`), **Arrange** (grouping, expand/collapse, columns). Reports and
  Documents act on the ticked rows, else on everything shown (the ageing report: the whole book).
- Notify owners is a plain button: colour on the Board means an exception.
- Header (`app/(app)/board/page.tsx`): "Due: any" (was "All statuses", which read as the stage);
  rep/region/stage dropdowns show in **Cards view only** — List view filters those from its
  column headers — unless one is still set, so nothing filters unseen. Totals + invoice + customer
  counts live under the title once. Not clicked through in a browser.

- **Readability pass (2026-11-09)**: the List and Cards views use the sidebar's
  scale — customer names and band totals 15px, rows 13px, secondary 12px, headers
  12px semibold `text-stone-300`; nothing on the Board is below 11px. Secondary
  text is `text-stone-400` and "empty / never" values `text-stone-500`:
  **`text-stone-600` is near-white in Light** (`--st-600` = 168), so don't use it
  for text. Recency reads "108 days ago" (`agoText`) and is no longer red — the
  overdue age and the next action carry the alarm; overdue reads "104 days over"
  (`overText`).
- **A band's "Last Email Ref" agrees with its invoices (2026-11-09).** It read
  only chases logged by hand, so an email sent today left a customer band at
  "108 days ago" above an invoice reading "today". `lib/board-contact.ts`'s
  `latestBandContact` takes the newest of each invoice's last email/chase, an
  invoice-level logged chase and a chase logged on the band, and shows that
  email's reference. `tests/board-contact.test.ts` fails on the old rule.
- **Statement of open invoices PDF (2026-11-09)**: the logo was never drawn for an
  org whose logo was UPLOADED — Settings stores that inline as `data:image/...;base64`
  (no Blob store), and `lib/statement-pdf.ts` only accepted `https://`. `safeLogoSrc`
  now accepts https or an inline image and refuses anything else. The Board's export
  route reads the logo from the org record, never the request body. Column headings:
  `table.lines th{text-align:left}` outranked `th.r`, so Amount/Status/Outstanding
  headings sat left of their figures — the right-align rule is now qualified.
  `tests/statement-pdf.test.ts` (HTML built by the pure `buildStatementHtml`).

## Posting Groups: ask only for what applies (2026-11-10)

Product owner: mapping is a one-time exercise the user does themselves, for informed
reporting. So **every account stays an explicit choice (no automatic fallback)**, but the
screen stops asking for what the company does not use. Rules pure in
`lib/accounting/account-roles.ts` (`tests/account-roles.test.ts`).

- **Production accounts are required only with the Manufacturing module**
  (`PRODUCTION_ROLES`: WIP open orders, labour/overhead absorbed, production variance,
  scrap loss; `requiredRoles(type, { production })`). `orgRoleScope(orgId)` reads the
  module; it feeds BOTH the block (`resolveItemAccounts` -> `unmapped`) and the screen, so
  they cannot disagree. A role that is not required is still refused by name by
  `roleAccount` if something posts to it. Turning Manufacturing on later makes them
  required again (posting blocks until chosen).
- **Shared accounts** (`SHARED_ROLES`: GRNI, purchase price variance, inventory
  adjustments, write-downs) are picked once in a card and WRITTEN TO EVERY GROUP through
  the existing PATCH. Storage is still per group, so the resolver is unchanged; inside a
  group those rows hide while they equal the shared choice ("Set separately for this
  group" shows them).
- **A group with no items neither warns nor counts** ("Not in use yet"). Progress reads
  "N of M accounts chosen" over groups in use.
- Each row shows what a separate account buys in reports (`ROLE_REPORT_HINT`); what posts
  there and the account type moved to the tooltip.
- **Known gaps, not built**: opening stock has no path of its own (a stock count gain
  credits Inventory adjustments, a cost-of-sales account, and control accounts refuse an
  Opening entry) so a first stock load distorts the first period margin; no landed-cost
  account; no sales-discount account. Not clicked through in a browser.

## Opening stock posts against Opening Balance Equity (2026-11-10)

Closes the gap named in the Posting Groups section above. Stock accounts are control
accounts and refuse the Opening Balances entry, so the only way to load starting stock
was a count gain, which credits Inventory adjustments (cost of sales) and overstated the
first period margin by the whole opening stock value.

- Stock Adjustments -> Count stock has a **This is opening stock** tick. It sends
  `opening: true` to `postStockCount`, which credits Opening Balance Equity
  (`openingEquityAccountId`, `lib/accounting/opening-balances.ts`) instead of the
  INVENTORY_ADJUSTMENT role. Still sourceType `StockCount` (ADJ- series), so listing and
  void work unchanged.
- **New lots only** (`openingCountError`, pure, `lib/inventory/adjustment-rules.ts`): an
  existing lot has a history, so changing it is a count difference, never an opening
  balance. Unit cost must be above zero.
- One item per count, as before. **Not built**: a bulk opening-stock import (many items
  at once), and the count screen is still behind the Manufacturing module, so an
  Accounting-only org cannot reach it. Not posted against a database or clicked through.

## Receive stock drawer: three steps (2026-11-11)

`components/receiving-console.tsx`'s drawer was redesigned from a mockup (Choose order -> Count items ->
Post receipt, with a `StepHeader` on each). Nothing about what posts changed: still one receipt per visit
through `POST /api/inventory/receiving`.

- **Hub**: Overdue / Due this week / Part received tiles filter the list (replacing the Expected / In
  progress tabs); orders are grouped by urgency; a part-received order shows `receivedFraction` (each open
  line's share, averaged, since lines are in different units). Fully received lines are not returned by
  `po-open`, so progress is over the lines still open, not the whole PO.
- **Count step** asks date, location and delivery note ONCE (they used to live in the per-item screen).
  **"Everything arrived as ordered"** stages every uncounted line at its full remaining quantity with no lot
  number, so the server assigns lots exactly as it does for a blank lot.
- **Shortfall choice** (`DraftLine.closeShort`): if less than expected is counted, the receiver says whether
  the rest is still coming or not (with a `CLOSE_REASONS` reason). "Not coming" closes the PO line only AFTER
  the receipt has posted, and a failed close is reported on the posted screen, never undoes the receipt.
- **Posted screen** offers "Create the bill" (opens the existing `BillDrawer` for that receipt),
  "Receive another delivery" and "Open the receipt" (`EditReceiptDrawer`), wired through
  `billReceipt`/`openReceipt` in `ReceivingConsole`.
- **Not verified in a browser** (dev server cannot reach Neon); typecheck and unit tests only. The
  per-item lot screen and "Receive without a PO" keep their old layout apart from the step header.

## BOM Builder: one drawer, one save (Phase 1, 2026-11-11)

Replaces the header drawer plus four per-line drawers in `components/bom-register.tsx`. PRD:
`docs/prd-bom-builder.md` (Phases 2-3 and open questions); mockup: `docs/bom-builder-mockup.html`.

- **UI** `components/bom-builder/` (`index.tsx` drawer, `product-section`, `lines-section`,
  `ops-cost-sections`, `item-typeahead`, `draft.ts`). A register row opens it for edit; "New BOM"
  picks a product and **copies its latest Active BOM** (new code `<source>-V2`, new ids). Lines are
  typed as `name amount` (+ Enter), amounts converted to the item's BASE unit when added. Draft
  quantities are strings, always in base units. Closing a dirty drawer asks before discarding.
- **Rules are pure** (`lib/inventory/bom-rules.ts`, client-safe): duplicates, validation, entry
  parsing, 4x quantity-typo check, advisory weight balance, cost roll-up. The drawer and the save
  route use the same code. Weight check is kg/g items only for now (no weight-per-unit column yet).
- **Atomic save** (`lib/inventory/bom-save.ts`): neon-http has no transactions, so it validates rules
  AND database facts first, then one multi-row insert per table. A create that fails part-way deletes
  its header; an edit that fails puts the old lines back; both log loudly. Edits carry `updatedAt` as a
  concurrency token (409 if someone else saved). Routes: `POST /api/inventory/boms/full`,
  `GET/PUT /api/inventory/boms/[id]/full`, `GET /api/inventory/boms/suggest?itemId=`. Admin-only
  writes; the old `bom-lines` / `bom-operations` routes are untouched.
- **A BOM lists each output pack (SKU), ingredient and packaging line ONCE** (migration `0134`, partial
  unique indexes). MO planning keyed outputs by SKU and summed ingredients by item, so a duplicate
  silently overwrote or merged. Checked read-only on dev AND production first
  (`scripts/_scan_duplicate_bom_lines.ts`): zero duplicates. The output and pack indexes are on
  `COALESCE(sku, zero-uuid)` expressions this drizzle version cannot declare, so only the input index
  is in `db/schema.ts`; the other two live in the SQL migration.
- **Output packs are SKUs of the SAME item** (qty = base content of one pack); a recipe with none makes
  the base unit and packaging may attach to it (`forSkuId` null). Co-products of a different item and
  rework outputs are NOT supported by MO completion; that needs its own work (PRD G3).
- Audit: `bom_created` / `bom_edited` (`docType: "bom"`). `lib/mcp/route-manifest.ts` regenerated.
- **Verified**: 37 unit tests; `scripts/_e2e_bom_builder.ts` against the dev DB (create, duplicate
  refused with nothing written, both indexes refuse a raw duplicate, edit, stale-token 409, cleanup);
  the sections server-rendered with sample data. **Not clicked through in a browser** (dev server
  cannot reach Neon). Not built: import, library/bulk swap (Phase 3).

### BOM Builder Phase 2, slice 1: substitutes, SKU limits, item facts (2026-11-11)

Migration `0135`, additive. Saved with the recipe; **enforced by manufacturing orders from slice 2
(below)** — an order planned before slice 2 has no copy of them and behaves exactly as it did.

- **`bom_line_substitutes`** (ordered, qty in the SUBSTITUTE's own base unit — no density/equivalence
  data exists, so there is no conversion) and **`bom_line_allowed_skus`** (supplier SKUs an ingredient or
  one of its substitutes may be drawn from; none = any). Both are keyed `(bom_id, primary_item_id)`, NOT
  by a `bom_lines` id: saving a BOM replaces its lines, which would orphan or cascade-delete them. The
  save path (`bom-save.ts`) rewrites them with the lines and restores them on a failed edit.
- **Rules** (bom-rules.ts): a substitute needs an amount, cannot be its own ingredient, cannot repeat on a
  line, cannot also be an ingredient of the same BOM; a substitute must be a stocked, consumable item. A
  SKU limit must name SKUs of THAT item, and is refused for `sourcing_policy = 'open'` items (they have
  no supplier SKUs). `allergenAdds` flags what a substitute adds; `followQty` offers "same weight".
- **`ap_items.weight_per_unit_kg` and `allergens text[]`** (fixed list of 14, `ALLERGENS`). Set from the
  drawer via `PATCH /api/inventory/items/[id]/attributes` (admin-only, its own route so it never touches
  the accounting re-validation the full item PATCH does). `kgPerUnit()` uses a mass unit's own factor,
  else the item's weight, so litre/case/bar items can now join the weight check.
- Verified: 50 rules tests; `scripts/_e2e_bom_builder.ts` against the dev DB (substitute round trip,
  edit-away, copy carries substitutes, cascade on delete, own-substitute and foreign-SKU refused); the
  controls server-rendered with sample data. Not clicked through in a browser.

### BOM Builder Phase 2, slice 2: manufacturing orders honour substitutes and SKU limits (2026-11-11)

Migration `0136`, additive. Decided with the product owner: **under a SKU limit a lot whose supplier SKU
is UNKNOWN is REFUSED** (a limit always means what it says), and **a substitute is only ever PROPOSED**:
a planner accepts it by allocating its lots, never automatically.

- **The MO keeps its own copy** (`mo_material_substitutes`, `mo_material_allowed_skus`), written by
  `snapshotMaterials` with the substitute amounts scaled to the order, like `mo_materials`. A BOM edit
  never re-plans an order, and an order planned before 0136 simply has none.
- **Pure rules** (`lib/inventory/allocation.ts`, 20 tests): `lotsAllowedBySku` (refused = "unknown" or
  "other"), `proposeSubstitute` (first substitute, in BOM order, that covers ITS OWN amount in full; never
  tops up a partial main item), `substituteConflict` (a material uses ONE source: its main item or one
  substitute, never a mix).
- **`lib/inventory/mo-allocations.ts`**: `allocationView` returns per material `limitSkuIds`, `refused`
  (with the message), `substitutes[]` (each with its own lots/suggestion), `usingSubstitute` and `proposal`.
  `setMaterialAllocation` accepts a material OR one of its substitutes, refuses a mix, and refuses a
  refused lot with a message that says why. `lot_allocations.for_item_id` records the material a
  substitute's lots stand in for.
- **Completion** (`mo-completion.ts`): a consumed substitute is costed as the material it replaced
  (`substituteOf`), so an ingredient substitute stays an ingredient and a packaging one keeps its per-pack
  split — before this it was costed as an ingredient only by accident. A mixed material or an untracked
  substitute is refused in `planCompletion`, BEFORE the entry posts. `production_consumptions.for_item_id`
  keeps what stood in for what after the allocations are released; `moDetail` shows it per completion.
- **`inventory_lots.supplier_sku_id`**: set by `commitReceipt` from a Bill line's supplier SKU
  (`documents.ts`) and from the PO line on a goods receipt (`receiving.ts`). **Blank for** no-PO receipts,
  stock counts, opening stock and production lots, by design. `scripts/_backfill_lot_supplier_sku.ts`
  (dry run by default, `--commit`) fills existing PO-linked lots; it was NOT run against production.
- **UI** (`components/mo-console.tsx`): a material card shows "Using X (substitute n)" and, when the main
  item is short, a proposal with a "Use X" button (that click is the confirmation); the lot step has a
  Source switch (main / each substitute) and says how many lots are not offered and why. "Allocate the
  rest" skips a material that has a proposal or a chosen substitute. `isCovered(l)` is the one definition
  of "has lots" (main item or the chosen substitute).
- **Verified**: `scripts/_e2e_mo_substitutes.ts` on the dev DB, all passing: copy to the MO, proposal when
  short, planner's choice recorded, mix refused both ways, completion consumed ONLY the substitute's lot
  and left the main lot alone, `for_item_id` recorded, MO detail names it, void restored the lot, unknown
  and other-SKU lots refused, allowed lot allocated, nothing left behind. **Not clicked through in a
  browser** (dev server cannot reach Neon).
- **Packaging substitutes were built later (2026-11-16, see "BOM batch unit, SKU-only outputs...")**: ratio per
  one main unit, same allocation/completion path. **Still not built**: a stock count or opening balance that
  records a supplier SKU; "units" for a lot's supplier SKU in `consumptionUnits` (still keyed on supplier id).

## No native confirm()/alert() — use lib/dialogs (2026-11-23)

88 browser popups across 57 files were replaced by one imperative API: `askConfirm(message): Promise<boolean>` and
`tell(message)` in `lib/dialogs.ts`, rendered by a single `<DialogHost />` in `app/layout.tsx` as the shared centred
`Modal`. A native popup looks foreign, some embedded browsers refuse it, it froze an automation run, and the text a
person most needs (why a delete was refused) lived in it. Write `if (!await askConfirm("Delete this?")) return;` (the
enclosing function must be async) and `tell("…")` for a notice.

- With no host mounted (server render) `askConfirm` answers **false**, so a destructive action never proceeds on a
  missing answer. Dialogs queue, so two in a row show one after the other.
- Prefer showing a refusal inline next to the action when there is a place for it (see the Journal delete modal);
  `tell` is for the many call sites that had nowhere else.
- `tests/no-native-dialogs.test.ts` fails on any `confirm(`/`alert(`/`window.confirm(` in `app/**` or `components/**`
  (comments ignored) and was proven to fail on a real violation. `mobile/` is a separate app and is not covered.
- Not clicked through in a browser for every site: the conversion was mechanical (TypeScript compiler API), checked by
  `tsc` and the full suite. A handler that must stay synchronous (reads the event after the question) would need care.

## ⚠️ A correlated subquery in a single-table drizzle select silently matches nothing (2026-11-23)

In `db.select({ … x: sql`(select … where a.fk = ${outer.id})` }).from(outer)` with **no join**, drizzle renders every
interpolated column **unqualified** (`"entry_id" = "id"`). Inside the subquery `id` resolves to the INNER table's `id`, so
the correlation compares a table to itself and the subquery returns nothing — no error, just a 0/NULL. Found twice in one
pass: the Budgets list "Cells" count and the Stock Adjustments list **amount** were both always 0. A joined outer query
qualifies columns correctly (the announcements read count is fine), which is why it hides. **Qualify by hand**
(`budgets.id`, alias the inner table) or check with `.toSQL()` before trusting a number.

### PAX Console — accountant-grade answers and an end-to-end bible (2026-12-16)

Asked for: "make an accountant's life easier with data entry and reporting… poor results are agents showing account ids
and reference numbers which are only for the back end… our bible should cover end to end operational knowledge".

- **Presentation** (`PRESENTATION_RULES`, `lib/pax/knowledge.ts`): name things as the screen does (customer name, document
  number, account as code · name), dates as 15 Dec 2026, money with two decimals and its currency; never a record id,
  QuickBooks Id/SyncToken, route, field or tool name. A record with no number is described by date, party, amount.
- **Reporting** (`REPORTING_RULES`): basis first (as-at date or period, currency, source and freshness), totals per
  currency with counts, the useful columns, what is excluded, what stands out, the screen to export from.
- **Data entry** (`ENTRY_RULES`, only when proposing): one `/api/search?q=<name>` duplicate check before a customer,
  supplier or item (stop and say it exists), use the party's currency/terms and the item's accounts, never guess an
  account or tax, check the arithmetic, and refuse a delete/void/settings change or anything in a read-only conversation
  AT ONCE with no lookups (those used to wander to the 8-step limit). Recipes fixed: a communication needs `customerId`
  and `direction`; a sellable/purchasable item needs `incomeAccountId` / `expenseAccountId`.
- **Evals**: the fixture's ids are now UUIDs like the app's (readable ids hid any leak), and every task carries
  `noBackendDetail()` (UUIDs, routes, tool and field names). New tasks `write-create-duplicate`, `rep-position`. The
  fixture serves `/api/search`, `/api/customers/{id}` and `/api/transactions/open`.
- **Bible**: new chapters 14 (reports catalogue, 72 reports: question, columns, route, caveats), 33 (Payables workspace and
  approvals), 75 (settings, employee and collector portals); all ten playbooks rewritten to today's tools.
  `tests/bible-coverage.test.ts` fails when a working screen is named by no chapter or playbook (marketing, legal,
  platform admin, print and consent pages are listed with reasons).
- **Fixed on the way**: the approver link's per-bill submit updated any bill id named in the request, across
  organisations (now only the link's bills, scoped to its organisation; `tests/approver-submit-scope.test.ts`, proven
  failing on the old code); `PATCH /api/contacts/[id]` wrote the request body straight into the row (could set `orgId`),
  now an allowlist of the contact's own fields; PAX may no longer propose number series, regions, countries or syncs.
- **Found, not fixed** (chapters 14, 33 and 75; `docs/bible/known-issues-security.md` #21–25): the Payables Approval
  Inbox, Workflow Rules, Settings threshold, payment-run detail and Reports screens read fields or call routes that do not
  exist; some open-document reports add currencies together; integrations connect/sync and email templates have no admin
  check on the server; deleting a user removes them from every organisation.

## Dye lots and job card (2026-12-23, migration `0176`)

The design is `docs/lot-job-card-research.md`. A dye lot takes rolls and kg from received lines (`dye_lot_lines`) without altering them; batches of it are
planned only on its own page, and a line in a dye lot is refused by stock planning, convert, merge and roll-list edits (`lib/dyeing/dye-lot-links.ts`).
`lot_receiving.dye_lot_id` is no longer written: read `dye_lot_lines`. A roll is free when in no batch or a Cancelled one (use that rule, never `batch_id is null`).
Check: `scripts/_e2e_dye_lots.ts`. Not built: finishing step, delivery challan changes, testing report.
`_e2e_customer_stock`, `_e2e_load_ingredients`, `_e2e_machine_loads` and `_e2e_process_tracking` already failed before this change.

## Routes, pre-flight and in-process controls (2026-12-23, migrations `0177`-`0179`)

- Each dye lot line has its own route (`lib/dyeing/routes.ts`); slit only for tube grey wanted open.
- Every batch start goes through `assertCanStart`; only a pending lab dip blocks.
- A dye lot batch is not finished with one Finish entry: **drain** (books formula plus top-ups, frees the machine), then route steps per line; the last
  step weighs the line, and `completeLoad` runs when all are weighed. `process_batch_lots.out_qty` then drives loss and delivery per line.
- A drained batch cannot be cancelled and its lines' routes are fixed. "Wet shade" is an in-bath check (`qualityStatus`): alone a match is not a pass.
- Chain release commands on the test suite's exit code, never through a pipe to `head`: a failing test was once pushed that way.
- **Process is a list, set where it is known (0180).** Receiving records what the exporter asked for, if stated, and it never blocks a line. The dye
  lot holds the dye methods (`dye_lots.processes`, more than one for a blend), editable until a batch is drained; treatments are per line
  (`dye_lot_lines.finishes`, null = as received) and drive heat-set, peach, brush and compact steps. The old `process` columns are unread.

## Testing report and colour standard (2026-12-23, migration `0181`)

- One report per dye lot (`test_reports`, `TR-`), a frozen snapshot; a re-test is the next revision. Judged only against limits someone set
  (`test_limits`, organisation then exporter); trims have no fabric metrics; only an admin passes a Fail, never with a figure missing.
- The verdict is a "Testing report" `load_checks` row on every batch, which `addCheck` / `deleteCheck` refuse to touch. "Report required" blocks
  delivery of that exporter's DYE LOT batches only. Passed, non-concession GSM shows at receiving. The exporter's print never shows the dye bath.
- A shade's `match_against` is the colour STANDARD (Pantone, Coloro, …) and `color_ref` its number. No colour list or value is shipped.
- **Delivery challan (0182)** is the print of a customer delivery when every line is in kg and one has a dye lot; otherwise the delivery note.
  Rolls, grey weight and references are frozen on each line (`customer_delivery_lines.challan`). Grey = the exporter's wastage basis, shared by
  finished kg so part deliveries add back exactly (`lib/dyeing/challan.ts`). The series is `DCD-`, renameable under Numbering.
- **On-time delivery (0183):** per dye lot, last delivery on or before the Expected Completion Date; lab dip still pending on that date = held, not
  scored (`lib/dyeing/on-time.ts`). **Returned goods are billed again only when fault is exporter and Charge is on** (`isBillable`, `lib/dyeing/billable.ts`). Cost of rework is on Batch Reports (`lib/dyeing/rework-cost.ts`).

## Job Board: the dye lot is the spine (2026-12-25)

After a poor demo ("does not follow a structured process"): the parts worked but no screen said where a job stood or what came next.
- **`lib/dyeing/job-flow.ts` is the one answer** to a dye lot's stage, what stops it and its ONE next step. The Job Board (`/supply-chain/jobs`), the dye lot
  page and the dashboard strip all read it. Never work out a stage or a next step in a component. Stages are derived, never stored or dragged.
- **`components/jobs/actions.tsx` opens the drawer for a step** wherever it is shown. A new step = an action in job-flow plus one line there.
- `fmt.weight` (2 decimals) is for READING weights; inputs and stored figures keep `fmt.qty`.
- **`Toast` takes `toast={...}`.** Seven dyehouse screens passed `message=` and drew nothing, so every refusal was silent. It is typed now; do not loosen it to `any`.
- **A list row is something to work from** (`components/row-actions.tsx`): the whole row opens the record (`openRow`/`RowOpen`), the likely next step is ONE
  named button, everything else is in `RowMenu` with its name. Never a line of unlabelled icons. Tabs with counts (`StatusTabs`) and a search sit above.
  A refresh after an action must not blank the list. Every Co-Manufacturer list uses it; use it for any other list. Dye Lots reads the
  Job Board's own data, so the two can never name a different stage.

## My Work, jobs and floor stations (2026-12-25, migration `0186`)

Found by doing all 13 dye house jobs on MSQ: nobody had a screen showing *their* work.
- **`lib/dyeing/my-work.ts` (pure) gives every open thing to one job**, from the same job flow, `atStation` and dashboard rules as the screens behind it. New kinds of work go there, not into a component.
- **`user_organisations.work_role` is display only** (which list and menu open first). Never read it in an access check (`tests/my-work.test.ts` pins that).
- `JobFlow.also` is a LIST: goods that are ready can always be delivered while a rework or another batch waits.
- Weight guards: `weightQuestion` (gain, or loss over tolerance) asks once; `correctFinished` changes a finished batch only while nothing rests on it. A testing report with no applicable limit needs a chosen result (`isJudged`): it used to save Pass by itself.
- `/accounting/new/PurchaseOrder?party=&items=<id>:<base qty>,…` opens a filled order. `Toast` is at the top: a drawer's Save button is bottom right.

## Customer orders: the colour breakdown before the fabric (2026-12-25, migration `0185`)

- `dye_orders` + fabrics (across) + colours (down) + lines (a kg cell). Rules pure in `lib/dyeing/orders.ts`, db half `orders-server.ts`, links shared with receiving and dye lots in
  `order-links.ts`. An order moves no stock and posts nothing; **progress is always derived** from `lot_receiving.order_line_id`, dye lots and deliveries, never stored.
- Receiving against an order is optional; the material and shade must match, over-receipt is said and never refused. One lab dip per colour, kept the same both ways (`syncDyeLotDips`; a lot holding two orders waits for both):
  a change on the order reaches its dye lots and back. Lots of different orders cannot be merged. Closed = no more fabric is coming; Cancelled only while nothing has arrived.
- An order is written with **`db.batch`, which neon-http runs as ONE transaction** (unlike `db.transaction`, which throws): use it for a multi-table write that needs no reads in between.
- The Job Board's first column is `ordered` (order colours still waiting for fabric); a dye lot is never at that stage. Check: `scripts/_e2e_customer_orders.ts`.
- Not built: price per colour on the order, a printed order confirmation, linking goods already received to an order, import of a whole order from Excel (only a kg block can be pasted).

## Samples and fabric tests (2026-12-29, migration `0187`; slice 1 of `docs/prd-sample-to-bulk.md`)

- **A sample (`dye_samples`, `SMP-`) is never stock**: no lot, dye lot, delivery or bill. Its fabric may be "not known yet"; its stage is derived (`sampleStage`).
- **A fabric test (`fabric_tests`) is never edited**: a new test is a new revision, of one sample or one received lot. `stated_fabric` and `received_item_id` keep what the store took it for.
- `testLot` is the ONLY path that changes a received lot's `item_id`: lot, movement and order link move in one `db.batch`, only while the lot is exactly as received. The test's `item_after` is read back from the guarded UPDATE, so a refused guard makes it null and aborts the whole transaction. Reuse that trick for a guarded multi-table write.
- Check: `scripts/_e2e_samples.ts`. Not built: a cutting taken from bulk; see the next section for the rest.

## Lab dips and colour approvals (2026-12-29, migration `0188`; slice 2 of `docs/prd-sample-to-bulk.md`)

- **A lab dip's amounts live on the dip (`lab_dips.recipe`), not in a draft formula.** The formula is created, already Approved, only by the customer's yes (`formulaFor`): an identical one on file is reused, else a new version of the one this shade uses, else a new code. This is the one path by which a non-admin makes a formula.
- **`approve` writes everything in ONE `db.batch`** (dip, formula, approval, order colours, dye lots, sample). `must()` wraps a guarded UPDATE so that finding no row divides by zero and rolls the batch back. Never add a write after the batch.
- `colour_approval_fabrics` holds only LIVE cover (unique per org, shade, fabric); withdrawing deletes those rows and keeps `withdrawn_fabrics`. Ask that table "is this approved?", never `colour_approvals` alone.
- Lab weights are never rounded (`labAmount`): do not use `roundQty` or `scaleFormula` for a 10 g piece.
- An order or dye lot approved by hand with "None of these" has no colour approval behind it. Withdrawing never changes orders or dye lots.
- Check: `scripts/_e2e_lab_dips.ts`. Not built: history and renewal (slice 4).

## Colour and shade are two fields; rates by kind of work (2026-12-30, migration `0189`)

- `shades.name` is the CUSTOMER's name for a shade (Midnight Navy), `shades.colour` the plain colour from a fixed list (navy) and `shades.depth` light/medium/dark. Prices, reports and searches group by colour and depth, never by the name. Colour may be blank on older shades.
- `service_rates` may name a dye method, colour and depth. Order of precedence: customer, goods, dye method, colour, depth (`pickRule`); a rule never applies to work that is not on record, and a blend meeting two rules equally gets the dearer. Not built: add-on charges for finishes (one rate per delivery line).
- Right first time is also by shade, by colour and depth, and by operator (batches' typed `operator`).

## Approval card and bulk fabric (2026-12-30, migration `0190`; slice 3 of `docs/prd-sample-to-bulk.md`)

- `lib/dyeing/approval-gate.ts` is the one rule: `labNeed` (why goods must see the lab first) and `startingDip` (the lab dip a dye lot starts with). Worked out when read, never stored; the approval is looked up from shade and fabric, never taken from the form.
- `receiving_settings.approval_rule` is `off` by default. A store's "No" (`lot_receiving.fabric_check`) counts whatever the rule, until the lot has a fabric test.
- The card's address holds only `colour_approvals.card_code`. Middleware and `safeNext` in the login page allow a return to exactly that shape after sign-in; keep the two patterns the same and never widen them.

## Tax on documents: one calculation for books, preview and paper (2026-12-30)

- `withTax` (documents.ts) prices every line; `taxPostings` (tax-engine.ts) says what is posted. The printed document and the dyeing invoice preview call the same two. Never work out a document's tax anywhere else: paper used to show an invoice on a tax code with no tax at all.
- A document may mix tax codes and plain tax rates. The dyeing delivery invoice has a Tax choice (`tax`: empty = each service's own, `none`, `rate:<id>`, `code:<id>`); loss-claim credits still use the service's own tax. Who may bill deliveries is `canInvoiceWork` (`lib/roles.ts`): admins, Full Access, or a custom role that edits Accounting.

## Colour readings and scales (2026-12-30, migration `0191`)

- `lib/dyeing/colour-reading.ts` reads QTX files (layout confirmed from published Datacolor files) and gives CMC 2:1 under D65/10 degrees. Its CIE tables are checked against the instrument's own X, Y, Z: never edit them by hand. `saveDipReading` reads the file again on the server. No pass or fail: the swatch decides.
- `lib/dyeing/scale.ts` reads a scale's text line; `use-scale.ts` is Web Serial (Chrome/Edge on a computer). A weight is taken only when still, and a unit is never assumed. **No real scale has been connected yet.**
- `lib/dyeing/waiting-weights.ts`: only WEIGHTS are kept and re-sent after an internet drop, because saving them twice is harmless. Never queue a start, drain, check or step: the first try may have arrived.
- `lib/guide-dyeing.ts` is the dyehouse guide. Rename a button and `tests/guide-dyeing.test.ts` fails: change the guide with it.

## Dyeing Suite: one product choice in the admin portal (2026-12-30, no migration)

- `lib/org-product.ts` is the one rule: a product is `standard` or `dyeing`, DERIVED from `organisations.dyehouse_edition` plus the Dyeing module, never stored as its own value. Choosing Dyeing Suite sets all five suite modules and the switch together and drops Data Studio; Standard clears the switch and removes nothing.
- `PATCH /api/admin/organisations/[id]/modules` takes `product` OR `enabledModules`; the switch can no longer be set alone. It refuses to drop a suite module. It judges only the change, so an organisation set up by hand before this can still be edited ("Complete the suite" on its page).
- Set at creation too (`POST /api/admin/organisations`, `ensure-org`); `ensure-org` never changes an organisation that already exists. Self-serve sign-up always creates Standard. The product only suggests the plan name; nothing in Stripe switches modules on.

## Dye house users: job and access set together (2026-12-30, migrations `0192`, `0193`)

- **One person may hold several jobs (2026-12-31).** Stored as text in one order, `store+buyer` (`jobsText` / `jobsFrom`), in `user_organisations.work_role` and in the role's preset (`dyehouse:store+buyer`: one role per combination, starting from each job's own role as the admin set it). They may do what ANY of their jobs may do and nothing more; `job` from `requireOrg()` and `useJob()` is therefore a LIST (`Held`): use `holds` / `refusal` / `.includes`, never `=== "lab"`. null = not narrowed; an EMPTY list = nothing allowed. A manager stands alone.

- `/supply-chain/users` (Dyeing > Setup > Users, admins). Shaped like Resources > People. `lib/dyeing/user-access.ts` is the rule: `work_role` alone still only tidies the menu; ACCESS is the control and is always one of the existing roles. "Their job only" = a custom role per job (`JOB_MODULES`), made on first use and found again by `org_roles.preset`; admins may tune it in Settings > Roles.
- **"Their job only" means that job's work and nothing else** (`lib/dyeing/job-duties.ts`): one table says which job holds each duty, one says which duty each request needs. `requireOrg()`, the page gate, the menu, the tabs and the buttons (`useJob().may("plan")`) all read it. **A new changing route under customer-stock, production or inventory needs a rule there** (`tests/job-duties.test.ts` fails without one, and it is refused until then); a route holding two jobs' actions narrows itself with `refusal(job, …)`. A step that is somebody else's shows "Waiting for: Planner", never a button. Shared reads are closed to a held job unless listed in `EVERYONE_READS`. An admin-only route a job needs for its own work uses `adminOr(role, job, duty)`. Live check on dev: `scripts/_e2e_job_limits.ts`.
- `POST/PATCH /api/org/users` take `access` + `workRole` and resolve them into a role first, so the own-role and last-admin checks still apply. `invite: true` emails a 24-hour link instead of taking a password. The job in an access check comes from the ROLE held (`role.job`, from its preset), never from `work_role`.
- "Switch to" is the read-only "Sign in as" (`lib/switch-to.ts`), and returns to the page it was started from.

## Easy to start, no unclear fields (2026-12-31, migration `0194`)

- **Getting started** (`/supply-chain/setup`, admins; card on My Work until ready). `lib/dyeing/setup.ts` works every step out from what exists: never store "done". A step opens the real form, or a short one for the first time (machines, dyes and chemicals, `service-drawer.tsx` for the item a price needs).
- **A field is asked once, where it is known, in the trade's own word.** Do not bring back: "what the customer calls it" (a shade has ONE name plus the number it is matched to), wash or description at receiving, a second colour reference. Old values still show. New colour field = `shades.light_source`, the light the buyer judges under.
- The receiving line shows fabric, shade, rolls and weight; the rest of the gate pass is folded. Anything that can block saving must not sit in a folded part unseen.
- `components/shade-name.tsx`: the dot is the plain colour and depth, never the exact shade. Use it wherever a shade is named.
- "Customer Materials" is now "Fabrics & Trims" on screen; the URL and column names did not change.
- `job-duties.ts` also limits READING: a list that is one job's screen needs a GET rule. Lists several jobs work from (dye lots, orders, batches, samples) stay open to all of them.
- `ensureSystemAccounts` takes a lock and checks inside the insert: a new company opens several screens at once, and it used to get two of every account.
- Drawer grids use `grid-cols-2 sm:grid-cols-N`: the gate and the floor use phones.
- **Running the app on this computer:** start `npm run dev` from the shell, not the preview tool, which lacks the certificate setting (`NODE_EXTRA_CA_CERTS`) and so cannot reach Neon. Older notes saying the dev server cannot reach Neon mean this.

## Colour memory (2026-12-31, migration `0195`)

- On every open sample and at `/supply-chain/colour-memory` (lab only): colours already dyed that are worth starting from, with formula, lab rounds and bulk results. Rules pure in `lib/dyeing/colour-memory.ts`; reading in `colour-memory-server.ts`. **Nothing is stored about a match and nothing is chosen by itself**: it is worked out from approved lab dips and finished batches each time.
- Order: done before, nearest reading, same public number, same shade on another fabric, then plain colour and depth; what was withdrawn or never came right in bulk below those. A reading is believed over a name. A buyer's own number matches only within that customer. **Another fibre is a guide and can never be started from.** Elastane is ignored when fibres are compared.
- `dye_samples.reading` is the customer's swatch read before anything is dyed; a dip's reading holds its standard too, so either gives the colour wanted.
- Another customer's name and photo go to admins only: the server leaves them out, never the screen.
- `rftLoads` (rft-server) is the one loader of right-first-time loads; use it, never a second count.
- Check: `scripts/_e2e_colour_memory.ts` (`keep` / `clean`). Not built from the design: a formula version made from bath additions, and renewing old approvals with a confirming dip.

## Customer window (2026-12-31, migration `0196`)

- A private page per dyeing customer at `/customer-window/[token]`, no login. Rules pure in `lib/dyeing/customer-window.ts`, everything else in `customer-window-server.ts`.
- **Every field that leaves is listed by hand** in `windowView` / `windowPaper`, and every query takes the organisation AND customer from the window, never from the request. Never spread a row or reuse a staff response there. Never shown: formulas, prices, machines, notes, failed or conceded reports, other customers.
- **One link per customer, the same in every email** (it changes only when it ran out, was renewed or closed), and an email says how much waits there (`waitingText`). A part of the page with nothing in it is not drawn.
- **A customer's answer (`lab_dip_replies`) changes nothing until the lab saves it.** The answer form sends `replyAt`; a reply changed since is refused. A pre-filled form takes the customer's name only when it records the same decision.
- The token is looked up by SHA-256 and kept encrypted. GET about a window never returns the address; only opening it (POST) does, because rep, view-only and "Sign in as" logins can GET. An expired window always gets a new address. AI connections are blocked from both route trees.
- Private links are scrubbed from Sentry (`lib/sentry-scrub.ts`): add a new keyed path there.
- The step shown is that of the goods furthest behind, so "Delivered" means all of it.
- Check: `scripts/_e2e_customer_window.ts` (`keep` / `clean`). Not built: a photo of the lab dip (it may show the formula).
- **Approval step**: `withApproval` holds received goods at "approval" while their lab dip is pending. Never show a passed date as expected (`expected()`); the date is the latest of the order colour's and its open dye lots'.
- **Emails to a customer** (`window-mail-server.ts`) go only when a person ticked the box. Read the address (`readTo`) BEFORE saving; a failed mail (`tellCustomer`) is reported and never undoes the save.
- **Messages (0200, `customer_messages`)**: one conversation per order. Everything there is read by the customer: never put an internal note, a log line or a system message in it. A message approves nothing. A reply settles only what was on the screen (`upTo`). `openThreads` feeds My Work.

## Dates at risk (2026-12-31, migration `0197`)

- `/supply-chain/late` (planner, managers, admins): when each open job will really be ready, why it misses its date, and what would save it. Rules pure in `lib/dyeing/late.ts`, loader in `late-server.ts`, both built on the Job Board's and the schedule's own loaders. Nothing about a forecast is stored.
- **A change marked `saves` has been played out first** and must not make another job miss its date. `tests/late.test.ts` really makes every rescue over 300 drawn plants: keep that test when changing the rules.
- Days after dyeing: set by the dye house (`receiving_settings.days_after_dyeing`), else the middle of its own batches (5 or more), else 3, and the screen says it is a guess. Every day is a working day, as on the schedule.
- Morning message: opt-in per person (`morning_messages`), at their own hour and time zone, sent hourly by Inngest. Claimed before sending; access is checked again each time.
- Not included: rework returns, samples, and batches with no dye lot (they still take machine time).
- Check: `scripts/_e2e_late.ts` (`keep` / `clean`).

## PAX Intelligence for the dye house (2026-12-31, migration `0198`)

- Design, formulas and phases: `docs/prd-pax-intelligence-dyeing.md`. The PAX conversation is the orchestrator; `ask_dyeing_agents` runs seven agents side by side, each with one tool, `report`, over its own datasets (`lib/pax/dyeing/catalog.ts`, `catalog-more.ts`).
- **The model never works out a figure.** The engine (`engine.ts`) does, also "highest" and "lowest"; `keepTraceable` cuts a sentence with a number that is in no report. Never pass a model raw rows to add up.
- **A dataset is open to whoever may open its `screen`** (`datasetRefusal`), and must agree with that screen: share its loader, then run `scripts/pax-dyeing-parity.ts`. A new dataset needs `screen`, and money measures marked as money.
- Conversations and saved reports keep report REQUESTS (role `report`, saved definition v2), never figures; they are worked out again under today's access.
- **Agents only read. Changes are a closed list** (`lib/pax/dyeing/changes.ts`: move a batch, save a job, plan a dye lot, record a check, order from Reorder). The model gives names; `prepare` finds the records and writes the request AND the card's words; the person applies it through the screen's own route. `isDyeHouseWork` still refuses any request a model words itself. A new change needs: its route and duty in `CHANGES`, its card in `describeChange`, a stale-card check, and a unit test per job.
- A `PO` in a dyeing question is the CUSTOMER's order, never a purchase order. Margin is `adminOnly`, as on its screen.
- Run a one-off with a script FILE and `</dev/null`: `npx tsx -e` hangs in this shell.
- `null` is "not on record" and shows as a dash; never let it become 0. A note about missing cost counts only the records in that report.
- After changing a prompt, a dataset or the model: `npx tsx scripts/pax-dyeing-eval.ts` (96 questions, about two minutes; `--id x --repeat 4` for one). A question that failed for a user is added there.
- Check: `scripts/_e2e_pax_changes.ts` (dev database; applies each change and reads it back). Not built: changes to deliveries, invoices and lab dips.
- **Reports by email and alerts (migration `0199`)**: rules pure in `lib/pax/messages.ts`, the hourly job in `messages-server.ts`, both routes and the job through `liveCaller`, which must refuse whoever `requireOrg` would. Only ever to the person themselves; no AI in either. Claim before sending (`last_sent_on`, `pax_alerts.rev`), put back on failure. An alert keeps WHICH problems were told, never a figure, and `whatIsNew` is the one rule for telling. A new alert = an entry in `ALERTS` with the dataset that guards it, plus its `…Problems` function. Check: `scripts/_e2e_pax_messages.ts`.

## Background job budget (2026-12-31)

- Inngest's free plan allows 50,000 executions a month, and each run AND each step counts. The 2-minute and 5-minute watchdogs alone used about 60,000; every Inngest job stopped on 22 December 2026 and nothing in the app noticed (the limit is the likely cause, not confirmed).
- `tests/schedule-budget.test.ts` adds up every schedule and keeps it under 20,000 a month, leaving the rest for real work. A new job that runs oftener than hourly needs a reason; prefer a longer interval.
- An import is failed only after `CHUNKED_QUIET_FAIL_MS` without progress, which must stay longer than the watchdog interval.

## The role a screen goes by (2027-01-01)

- **Never read `session.user.role` in a screen: use `useRole()` / `useIsAdmin()`.** The session keeps the GLOBAL role from signing in, so a person just made an admin (or with another role in this organisation) saw the wrong buttons. `tests/shown-role.test.ts` guards it. Only platform-staff checks may use the session. The server was always right (`requireOrg`).
- An admin starts with the whole Dyeing menu, whatever jobs they hold; the job menu is one click away.
- The Dyeing Suite shows three tabs: Dyeing, Accounting, PAX Intelligence (`EDITION_WORKSPACES`). Up to three tabs all show their names.

## Say colour, not shade (2027-01-01)

- **On every dyeing screen, message and print a customer's shade is called "colour"** (product owner). Its plain navy/red/black field is "basic colour". Never put the word shade on a screen again. Code, tables, addresses and PAX dimension keys keep `shade`; the PAX label of `shade` is "Colour" and of `colour` is "Basic colour".
- The in-bath check is stored as "Colour in the bath" (`WET_SHADE`).
- **"+ Add new …" sits at the foot of its dropdown and nowhere else** (`CREATE_NEW` in `create-new.tsx`): never a second link under the field.
- **A form that can start with a new customer uses `CustomerField`** (`components/customer-field.tsx`): pick one or add one without leaving the form. The duty `customer` lets store, planner, lab and accounts add; changing a customer stays with whoever keeps the books.

## The sample form (2027-01-01, migration `0201`)

- Lists and wording in `lib/dyeing/sample-request.ts`, rules in `readSample`. Only customer, request type and a colour (swatch, file, listed colour, reference or an earlier sample) or the tests are needed. **Nothing is pre-ticked or assumed**: lights, options and tolerance come only from the customer's own last sample (`sampleStart`), and the form says which.
- `kind` = dip, repeat or test. A test sample keeps nothing about a colour, is refused a lab dip, and stands at "report" once tested. The buyer's tolerance is shown, never used to pass or fail.
- Fabric test figures beyond GSM and width live in `figures.measured`, keyed by `SAMPLE_METRICS`. A new test = one line in `SAMPLE_TESTS`.
- Approval of a bulk lot is not a sample: it starts from the dye lot. Check: `scripts/_e2e_sample_request.ts`.

## The colour card (2027-01-01, migration `0202`)

- One set of fields (`components/customer-stock/colour-card.tsx`) adds a colour and changes one. Name and number are its identity; letters, lights, basic colour, depth, file and photo may change.
- Depth is `light | medium | dark | extra dark`. **Compare depths with `depthFits` / `runsDepth`, never `===`**: what is set for dark also holds for extra dark until it has its own. Fluorescent is a tick, not a depth, and is said by `colourRef`.
- A QTX file only suggests (`suggestFrom`); a person's choice stays. `listShades` never returns the photo's address or the reading's curve. A repeated number is asked about (`same`), never refused. Check: `scripts/_e2e_colour_card.ts`.

## The lab dip window (2027-01-01, no migration)

- Two lists, dyes and chemicals (`dip-lines.tsx`), split by the item's category (`dipGroup`), never by asking. Sent date, customer email and photo belong to the sample's own screen: do not bring them back here.
- **Sending is one step with the email first** (`send-drawer.tsx`): marking it as sent without an email is the exception. Same mail as everything else to a customer (`mailWindow`); a dye house with no mailbox is told so before, not after.
- It opens on the colour to match (`dip-goal.tsx`): nobody should type a recipe without seeing what it is for.
- **Salt, soda and water come from a standard set** (`chemical_sets`, 0205; rules in `lib/dyeing/chemical-sets.ts`): amounts by total dye, typed once by the company. Never ship figures: they come from the dye supplier. A set is filled in by itself only when exactly one fits the sample's single dye method, never over a copied recipe or typed chemicals, and changing a set never changes a lab dip. Changing one filled figure makes all of them that lab dip's own. Check: `scripts/_e2e_chemical_sets.ts`.
- **The solution of a dye belongs to the dye** (`ap_items.lab_strength`, 0206; null = 1%, 0 = weighed dry), set under Formulas > Lab standards. A line holds `DYE_OWN` until somebody picks another for that lab dip. Saved lab dips keep theirs.
- **A formula comes from an approved lab dip.** Typing one in is for old recipes only: do not bring back "New formula" as a main button, nor recording lab dips on a formula (`formula_trials` are shown where they exist, never started). An approved formula is shown to read, not as greyed-out boxes.
- A copied recipe keeps its units, steps and step order exactly, or approving it would make a needless new formula. Heavy or large figures are only pointed out, never refused.

## The sample page (2027-01-01, no migration)

- Order: where it stands with its steps, lab dips once there are any, then colour, fabric, tests, colour memory, customer's details. Headings are `Card` in `components/samples/detail-parts.tsx`; an empty fact is not drawn.
- **A sample has ONE way to end from where it stands (`sampleEnd`), in words true of it**: cancel while nothing was sent, close without an approval only after the customer saw a lab dip, close when approved or when the results are out. The server refuses the others. Steps are derived (`sampleSteps`).
- **Fabric comes with its weight** (`weightProblem`, form and server): required on a new sample, never on one recorded before the rule, and never taken away once given.
- **A colour file is shown in full and in words, never as a bare name** (`ReadingNote`; its curve is sent with one opened sample, never with the list), and questioned when it can hardly be the colour wanted (`unlikeColour`: blue against orange, never blue against navy). It warns and never blocks; a wrong file can be replaced or removed, because colour memory searches by it.
- **A lab dip is compared under daylight, TL84, CWF and a home bulb** (`lib/dyeing/lights.ts`; tables in `light-tables.ts` are generated from the published CIE data, never edited by hand). It warns when a match holds only in daylight, by the buyer's tolerance or 1. UV is never worked out. Worked out when read from the stored curves, so older readings have it too.
- **The QTX file is kept whole** (`colour_files`, 0203; one per sample, lab dip or colour, written in the same `db.batch` as the reading). There is no published rulebook for QTX: `lib/dyeing/qtx-file.ts` names the fields real files carry and shows any other under its own name; never give a meaning to one that is not known (`BAT_PF_JUDGE`, the tolerance layout). A machine's own X, Y, Z are for a light the file does not name, so `machineCheck` looks for the light that fits; none fitting proves nothing wrong. Checked on 967 published readings: 923 fit within 0.5.
- The fabric test form is four numbered cards (the fabric itself, results, which fabric, about the test). Results are one row per TEST, grades are picked not typed, and it opens on the asked tests still to do; a figure's wording inside its test is `RESULT_PARTS`.
- **The Samples page is a colour board and a list** (`components/samples/board.tsx`, `table.tsx`; rules in `lib/dyeing/sample-board.ts`). A card moves only because the work was done, never by dragging. Its colour is the swatch photo, else a measured reading, else the basic colour marked as such; a reading that can hardly be this colour (`unlikeColour`) is never shown. `screenColour` is for finding by eye, never for matching. Saved views and layout are per browser. Bulk: `PATCH /api/customer-stock/samples { ids, rush?, neededBy? }`. Use the same card and bar for Dye Lots or Customer Orders, not a new look.
- **Tests are saved over several days** (0204). Each save is its own row with its own day and tester; `resultTable` shows the newest figure of each, and two halves of one test may come from two saves. A testing-only sample stays in testing until every test asked for is in; a colour waits only for the fabric, which may be unknown (`item_after` null) until then. After the first save the form asks only for what is missing: what is on record is listed, with "Test again". The guard on a test is its `revision`, not `item_after`. A later test without a GSM must never blank an earlier one.
- An action must never name something that has not happened. Nobody is offered "Record the answer" for a lab dip that was not sent.

## The fabric form (2027-01-01, no migration)

- Taps, not dropdowns (`material-drawer.tsx`; rules in `material-spec.ts`). Elastane is read from the fibres; `spec.lycra` stays stored, and only records from before may hold a yes or no of their own.
- **"Not sure yet" (`fibresUnknown`) is a shared placeholder**: once goods stand on it, it is never filled in. The fabric test moves each lot or sample to the right fabric.
- `withElastane`: the largest other fibre makes room for elastane (60/40 + 5 = 55/40/5). Never in the lab's test form, whose figures are measured.
- Buttons are ordered by what the company's own lots came on (`mostUsed`). `usualProcesses` only suggests. Never ask GSM, width or shrinkage here, and do not add wovens (poplin, twill) before metres are designed.
