---
id: reports-catalogue
title: Reports catalogue — every report, the question it answers, its columns, and how to fetch it
modules: [accounting, receivables, payables, manufacturing, resources, reporting]
code: [app/(app)/accounting/reports, components/finance-reports.tsx, components/sales-reports.tsx, components/procurement-reports.tsx, components/stock-reports.tsx, components/item-ledger-report.tsx, components/stock-vs-gl-report.tsx, components/lot-traceability-report.tsx, components/delivery-performance-report.tsx, components/delivery-risk-report.tsx, components/production-performance-report.tsx, components/jobwork-yield-report.tsx, app/(app)/reports/page.tsx, app/(app)/ar-report/page.tsx, app/(app)/performance/page.tsx, components/board-list.tsx, app/(app)/payables/reports/page.tsx, app/(app)/payables/performance/page.tsx, app/(app)/reporting, app/api/reporting, app/api/reports, components/executive-overview.tsx, app/(app)/supply-chain/reorder/page.tsx, components/my-reports.tsx, components/team-reports.tsx, components/timesheet-compliance-report.tsx, components/resource-utilization-report.tsx, components/hours-variance-panel.tsx, app/(app)/resources/cost/page.tsx, components/machine-utilisation-report.tsx, app/api/pax-console/analyze/route.ts]
---
# Reports catalogue

## What this is
A map of every report in the app, so an agent can turn an accountant's question into the right report and present the answer in business terms. For each report: the question it answers, where a person finds it, what it shows (in the words on screen), its period controls, the route and query fields an agent calls, its module gate, whether it exports, and its traps.

How the financial statements are computed (placement of accounts, columns, comparison, saved views, export rules) is in `chapters/13-financial-reports-and-statements.md`. This chapter does not repeat it; it only lists those statements so the catalogue is complete.

**How to read each entry.** Plain words are what the accountant sees. Text in backticks is for the agent only (routes, query fields) and must never be shown to the user.

## Vocabulary
- **Native books / native ledger**: the org keeps its books in this app; statements come from its own journal. **Synced org**: the books live in QuickBooks or Xero and are mirrored here (chapter 22).
- **As-at report**: a position on one date (Balance Sheet, ageing, stock). **Period report**: activity between two dates (P&L, cash flow, sales).
- **Native ageing** vs **receivables ageing**: the Accounting hub's Aged Receivables reads the native ledger's posted invoices; the Receivables reports read the invoice register (`invoices`), which for a synced org holds the provider's own balances. They answer the same question for different kinds of org.
- **Provider report**: a report fetched live from QuickBooks or Xero (the Reporting workspace). It is their figure, not ours.

## Rules that apply to every report
- **Currencies are never added together** on the receivables, executive and resources surfaces: totals are per currency, or the screen shows the one currency it reports and lists the others apart. (lib/ar-currency.ts, components/executive-overview.tsx, app/(app)/reports/page.tsx)
- **Some older lists do add across currencies and say nothing**: Open Purchase Orders and Open Sales Orders sum each order's remaining value regardless of the order's currency; the Payables AP Ageing route sums bill balances regardless of currency. State the currency of each row, never quote those totals as one figure when more than one currency is present. (app/api/inventory/procurement-reports/route.ts, app/api/inventory/sales-reports/route.ts, app/api/payables/reports/ap-aging/route.ts)
- **The native ledger reports (open invoices/bills, ageing, cash flow, tax, credits, Stock vs GL) are in home currency** because they read journal lines, which are booked in home currency. (app/api/inventory/sales-reports/route.ts, lib/accounting/analysis.ts)
- **A deleted invoice is not receivable.** Every receivables surface that totals the invoice register filters out deleted invoices. (app/api/reports/ar-snapshot/route.ts, app/api/reports/executive-overview/route.ts, lib/ar-aging.ts)
- **Receivables are reported as at a date: an invoice dated after the as-at date is left out; an invoice with no date is kept.** (lib/format.ts `isWithinAsAt`, app/api/reports/ar-snapshot/route.ts)
- **A report built on the shared report shell exports only when its data matches the controls on screen**; while refreshing, failed, or fetched for different dates, the Export menu is disabled. (components/ui.tsx, e.g. components/finance-reports.tsx)
- **The summary financial statements refuse a synced org** (chapter 13). The other native ledger reports below do NOT refuse: for a synced org they simply read a near-empty native ledger and show little or nothing. Check where the books are kept before quoting them. (app/api/accounting/aging/route.ts, app/api/accounting/cash-flow/route.ts)

## The catalogue

### A. Financial statements and ledger (Accounting → Reports, "Financial statements")
All need the Accounting module. Full detail in chapter 13.

| Report | Answers | Screen | Agent route |
|---|---|---|---|
| General Ledger | "Show me every posting to account X / for customer Y." | `/accounting/reports/general-ledger` | `GET /api/financials?statement=general-ledger` with `from`, `to`, account/name/project filters |
| Journal | "Show me every line of every transaction in the period, grouped by transaction." Columns are chosen in Customise (Reorder / More columns), the way QuickBooks does. | `/accounting/reports/journal` | `GET /api/accounting/journal-report` with `from`, `to` (max 5,000 lines; says so when cut) |
| Trial Balance | "Do the books balance? What is each account's balance at date X?" | `/accounting/reports/trial-balance` | `GET /api/financials?statement=trial-balance&asOf=` |
| Profit & Loss | "What did we make this month / year? By month, by class?" | `/accounting/reports/profit-loss` | `GET /api/financials?statement=profit-loss&from&to[&columns][&compareTo]` |
| Comprehensive Income | "Profit plus other comprehensive income." | `/accounting/reports/comprehensive-income` | `statement=comprehensive-income&from&to` |
| Balance Sheet | "What do we own and owe at date X?" | `/accounting/reports/balance-sheet` | `statement=balance-sheet&asOf[&columns][&compareTo]` |
| Changes in Equity | "How did equity move over the period?" | `/accounting/reports/changes-in-equity` | `statement=changes-in-equity&from&to` (both required) |
| Cash Flow | "Where did cash come from and go?" | `/accounting/reports/cash-flow` | `GET /api/accounting/cash-flow?from&to` |

All seven export to Excel, PDF and Print. (app/(app)/accounting/reports/page.tsx, components/cash-flow-report.tsx)

### B. Accounting — receivables, payables, tax, currency, budget (Accounting → Reports, "Receivables & payables")

**Aged Receivables / Aged Payables (native)**
- Answers: "Which customer invoices / supplier bills are unpaid, and how overdue are they, as at date X?"
- Screen: `/accounting/reports/aged-receivables`, `/accounting/reports/aged-payables`. One "As of" date (defaults to the viewer's today).
- Shows: five bucket cards (Current, 1–30, 31–60, 61–90, 90+ days); a list with Doc (the document number), Customer or Supplier, Due, Age, Total, Open; footer "Total receivable" / "Total payable".
- Agent: `GET /api/accounting/aging?side=receivable|payable&asOf=YYYY-MM-DD`. Rows carry the document number, party name, due date, total, open and bucket.
- Rules: overdue is counted from the due date (else the document date); open = control amount less applied payments and credits. Native posted Invoices/Bills only, home currency. (lib/accounting/analysis.ts `aging`)
- Export: yes. Gate: Accounting.

**Credits & Adjustments**
- Answers: "Why are we issuing credits? Which manual journals were posted and why? How late do bills reach us? What was edited after posting?"
- Screen: `/accounting/reports/credits-adjustments`, from/to.
- Shows: credits by reason (and as a share of sales), supplier credits by reason, journals by purpose, bill capture lag, edits after posting, a document list (Document, Type, Date, Amount, Reason, Memo). A missing reason shows as "Not recorded".
- Agent: `GET /api/accounting/adjustments?from&to` (defaults: 1 January of the `to` year to today). Native entries only; mirrored provider entries excluded. (app/api/accounting/adjustments/route.ts)
- Export: yes. Gate: Accounting.

**Budget vs Actual** — "Are we on budget?" Screen `/accounting/reports/budget-vs-actual`; agent `GET /api/accounting/budget-vs-actual?budgetId&from&to`. Needs a budget and native books. Detail in chapter 13. Export: yes.

**Sales Tax Liability**
- Answers: "How much tax do we owe for the period?"
- Screen: `/accounting/reports/tax-liability`, From / to (from defaults to the start of the fiscal year).
- Shows: Opening balance (owed at period start), Output tax (on sales), Input tax (on purchases), Adjustments / payments (only when not zero), Net for period, Closing balance (payable, owed to the tax authority).
- Agent: `GET /api/accounting/tax-liability?from&to`. (components/finance-reports.tsx) Rules in chapter 12. Export: yes.

**Currency Exposure (FX)**
- Answers: "What are our foreign-currency balances worth today, and what is the unrealised gain or loss?"
- Screen: `/accounting/reports/fx-exposure`, one as-of date.
- Shows: Account, Ccy, Foreign balance, Booked (home), Rate now, Revalued, Unrealised G/(L).
- Agent: `GET /api/accounting/fx-exposure?asOf`. (components/fx-report.tsx) Rules in chapter 12. Export: yes.

**Accounting dashboard** — "What needs my attention in the books?" `/accounting/dashboard`, agent `GET /api/accounting/dashboard?today=YYYY-MM-DD` (the viewer's local date). Detail in chapter 13. No export.

### C. Receivables (Receivables module)

**Receivables reports — ageing views** (`/reports`, sidebar group "Receivables")
- Views: **Aging by Customer**, **Aging by Project**, **Aging by Region** (with % of AR, customers and invoices per region), **Aging by Rep** (portfolio per sales rep).
- Answers: "Who owes us, how old is it, grouped by customer / project / region / rep, as at date X?"
- Controls: one "As at" date (defaults to the viewer's today; can be moved back or forward). Region filter.
- Shows: Customer / Project (expandable to invoices), buckets CURRENT, 1 - 30, 31 - 60, 61 - 90, 91 AND OVER, Total; region and rep views add Customers, Invoices and % of AR.
- Agent: `GET /api/reports/ar-snapshot?asOf=YYYY-MM-DD` with `live=1` when the date is the user's today. Rows are open invoices with balance, due date, customer and project; bucket them by days past due.
- Rules: today's position uses each invoice's provider balance (QuickBooks, Xero or Sage) or total less paid; a past date is rebuilt from QuickBooks' own aged receivable report when QuickBooks is connected, else from the local event history (best effort). Mixed currencies trigger a warning on screen. (app/api/reports/ar-snapshot/route.ts, app/(app)/reports/page.tsx)
- Export: "Export to Excel". Gate: Receivables.

**Receivables reports — sales views** (same page, group "Sales")
- Views: **Sales Overview** (revenue KPIs and period-over-period trend), **Sales by Customer / Project / Region / Rep**.
- Answers: "How much did we invoice, net of credit notes, by customer / project / region / rep, for period X?"
- Controls: This Month, Last Month, Last 3M, Last 6M, YTD, Last 12M, All Time, Custom.
- Shows: #, the grouping, Gross, CN Adj. (credit notes), Net Revenue, Projects, Invoices, Avg Invoice, % of Total. Money is shown per currency.
- Agent: no dedicated route; it is computed in the browser from the invoice register. For totals use the `analyze` tool (section H) or `GET /api/invoices` and group yourself, per currency. (app/(app)/reports/page.tsx)

**Accounts Receivable Report (printable)** — `/ar-report`, opened from the Receivables dashboard ("as at" carried in the address).
- Answers: "Give me a board-ready AR pack."
- Shows: Total Receivable, Overdue, 90+ Days, Disputed (each with a count); Aging Summary (Current to 90+ days); Payment Pipeline (Broken Commitments, Due This Week, Due This Month, Total Committed); Debtor Analysis (Customer, Open Balance, Overdue, % of AR, Concentration, Last Chased); Payment Commitments (Customer, Amount, Invoice Due, Payment Promised, Status).
- **It reports only the dominant currency** (the currency with the most open balance); others are left out of the figures. Say so. (app/(app)/ar-report/page.tsx)
- Agent: same data as `GET /api/reports/ar-snapshot`. Export: "Print / Save as PDF" (browser print).

**Collections performance (rep scorecard)** — `/performance`.
- Answers: "How is each collector doing?"
- Shows: Total Open AR, Total Overdue, Cash Collected, Emails Sent, Open Tasks; per rep: Customers, Open AR, Overdue, Overdue %, 90+ Days, Avg DPD (days past due), Cash MTD/WTD, Emails, Replies, Tasks. Money per currency. Empty until reps are set up. (app/(app)/performance/page.tsx) No dedicated route; no export.

**Collections Board exports** (Board → Reports / Documents menus; chapter 20)
- **Board as Excel**: the rows and columns as filtered on screen.
- **Chase report**: detail plus a summary by owner.
- **A/R ageing & chase**: the ticked invoices, else the whole open book (not just the filtered view), customer then project.
- **Statement of open invoices** (PDF or Excel): for the customer, grouped by customer then project.
- **Invoice PDFs (ZIP)**: ticked invoices only. (components/board-list.tsx)
- Built in the browser from the Board's data; an agent reads the same data through `GET /api/reports/ar-snapshot` or `analyze`.

**Receivables dashboard** — `/dashboard`: KPIs and receivable composition from the same `ar-snapshot` data, so it reconciles with the ageing views. Chapter 20.

### D. Payables (Payables module)

**Payables reports** — `/payables/reports`, three tabs:
- **AP Aging** (Supplier, Current, 1–30, 31–60, 61–90, 90+ Days, Total; CSV export) — route `GET /api/payables/reports/ap-aging` (bills in the Payables register not marked paid, bucketed by due date against the UTC today).
- **Cash Requirements** ("What must we pay and when?": Due Today / This Week / Next 7 Days / Next 30 Days / Future; Supplier, Bill #, Due Date, Amount, Currency, Days, Status) — route `GET /api/payables/reports/cash-requirements` (approved, ready-for-payment or scheduled bills not paid).
- **Supplier Performance** (Total Billed, Total Paid, Outstanding, Avg Days to Approve, Open Queries).
- **Caution, verified in code:** the screen expects field names the two routes do not return, and the Supplier Performance route does not exist, so this page may show empty or fail. Prefer Aged Payables (section B) for native books or AP Ageing (section E) for synced books. (app/(app)/payables/reports/page.tsx, app/api/payables/reports)

**Payables performance** — `/payables/performance`: Total Open AP, Overdue, Paid (period), Pending Approval, Ready for Payment, an ageing count by bucket, and per supplier Open Bills, Open AP, Overdue, Overdue %, Avg DPO (days payable outstanding), On Hold, Pending Approval. Money per currency. Built in the browser from `GET /api/payables/bills?limit=2000`. No export. (app/(app)/payables/performance/page.tsx)

### E. Reporting workspace — reports from QuickBooks / Xero (needs Reporting switched on)
Shown only when the organisation's Reporting setting is on; the route refuses otherwise. (components/sidebar.tsx, app/api/reporting/[type]/route.ts)

| Report | Screen | Period |
|---|---|---|
| Profit & Loss | `/reporting/profit-loss` | from–to |
| Balance Sheet | `/reporting/balance-sheet` | as at |
| Cash Flow (Xero: Cash Summary) | `/reporting/cash-flow` | from–to |
| Trial Balance | `/reporting/trial-balance` | as at |
| AR Ageing | `/reporting/ar-aging` | as at |
| AP Ageing | `/reporting/ap-aging` | as at |
| Executive Summary, Bank Summary (Xero only, not in the menu) | `/reporting/executive-summary`, `/reporting/bank-summary` | as at |

- Agent: `GET /api/reporting/<type>?from&to&asOf` (type as in the screen path). Defaults: as at today (UTC), from the first of that month.
- Rules: QuickBooks is used when connected, else Xero; QuickBooks reports are accrual basis; ageing is by report date in 30-day periods. **These are the provider's figures, labelled as theirs**, never our ledger. Export: CSV. (app/api/reporting/[type]/route.ts, app/(app)/reporting/[report]/page.tsx)

**Executive Overview** — `/reporting/executive-overview`.
- Answers: "One-page picture of the business."
- Shows: Cash, Receivable, Payable, Inventory value, Awaiting approval, Working capital; Profitability: Revenue, Gross profit, Net profit for month to date and year to date (calendar year, UTC today). Receivable and payable are per currency; other currencies are listed apart, "not included above".
- Cash and profit come from our native ledger, receivables and payables from the invoice and bill registers, so for a synced org the ledger figures may be empty. Agent: `GET /api/reports/executive-overview`. No export. (app/api/reports/executive-overview/route.ts)

**Management P&L (by profit centre)** — `/reporting/by-dimension`.
- Answers: "P&L by our own management lines and profit centres."
- Shows: your own P&L lines (rows) by profit-centre value (columns) plus "Unallocated"; a reconciliation that shows anything "Not mapped to a P&L line" rather than dropping it.
- Needs QuickBooks connected and a structure set up under P&L Structure (`/reporting/structure`), with Profit Centers (`/reporting/studio`) and mapping Rules (`/reporting/rules`) — those three are setup screens, not reports.
- Agent: `GET /api/reporting/report?from&to[&dimensionId]` (both dates required). (app/api/reporting/report/route.ts)

### F. Supply chain, stock and trade (Accounting → Reports, groups shown only with Manufacturing)
Every route below is under `/api/inventory` or `/api/production` and needs the Manufacturing module (except Stock vs GL). (lib/modules.ts, app/(app)/accounting/reports/page.tsx)

**Stock Valuation (Summary and Detail)**
- Answers: "What is our stock worth now, per item / per lot?"
- Screen: `/accounting/reports/stock-valuation` (summary) and `?view=lots` (detail). **Current position only; no as-at date.**
- Summary shows: Item, Code, Category, On hand, Avg cost, Value. Detail shows: Item, SKU, Lot #, Expiry, Where (location), Remaining, Unit cost, Value; each lot links to its trace.
- Agent: `GET /api/inventory/reports?type=valuation` or `type=lots`. Values at FIFO lot cost. Export: yes. (components/stock-reports.tsx)

**Stock Status**
- Answers: "What is below its minimum? What can we promise?"
- Screen: `/accounting/reports/stock-status`.
- Shows: Item, Code, On hand, Where, Expected (PO / MO), Committed (SO), Allocated (MO), Available, Min., Status (out of stock / below minimum).
- Agent: `GET /api/inventory/reports?type=status`. Expected is the remaining output of open manufacturing orders plus open purchase orders; allocated stock counts against availability. Export: yes. (app/api/inventory/reports/route.ts)

**Item Ledger (stock card)**
- Answers: "Show every movement of item X with its running quantity and value."
- Screen: `/accounting/reports/item-ledger`, to-date required, from-date and item optional.
- Shows per item: opening, then Date, Type, document, Lot, In, Out, Unit cost, Value, Balance qty, Balance value, closing; a banner ties total stock to the books. "No ledger entry" marks stock that carries value but was never posted.
- Agent: `GET /api/inventory/item-ledger?to=YYYY-MM-DD[&from][&itemId]`. Transfers are left out. The result can be cut off at a limit and says so (`truncated`); never present a cut-off result as complete. Export: yes. (app/api/inventory/item-ledger/route.ts, components/item-ledger-report.tsx)

**Stock vs GL**
- Answers: "Does stock agree with the inventory accounts in the books?"
- Screen: `/accounting/reports/stock-vs-gl`, as-at date.
- Shows: Inventory account, Posting groups, Stock value, GL balance, Difference; and WIP account, Open orders, GL balance, Difference.
- Agent: `GET /api/accounting/stock-vs-gl[?asAt=YYYY-MM-DD]`. Read-only; never seeds accounts. Export: yes. (app/api/accounting/stock-vs-gl/route.ts) Detail in chapter 40.

**Lot Traceability**
- Answers: "Where did lot X come from and where did it go?" (recall, audit).
- Screen: `/accounting/reports/lot-traceability`, pick an item and a lot or search.
- Shows: Lot / Batch, Total Quantity, Unit Cost, On hand now, Value on hand, Reconciliation; then sections: raw material procurement and consumption, subcontract processing, cost rollup summary (for made lots), or where this lot came from (supplier, PO, goods receipt); stock movement; what it became; outbound distribution (shipment, invoice, sold-to customer).
- Agent: `GET /api/inventory/lots?q=` or `?itemId=` to find the lot, then `GET /api/inventory/lots/<lot>/trace-report`. Export: yes. (components/lot-traceability-report.tsx)

**Subcontractor Yield & Wastage**
- Answers: "Which job worker wastes the most material?"
- Shows per vendor: Closed orders, Sent, Received, Actual yield, Expected (avg), Wastage value. **Closed orders only.**
- Agent: `GET /api/inventory/jobwork-reports?type=vendor-yield`. Export: yes. (app/api/inventory/jobwork-reports/route.ts)

**Supplier / Customer Delivery Performance (OTIF)**
- Answers: "Do suppliers deliver on time and in full? Do we ship to customers on time?"
- Screen: `/accounting/reports/delivery-performance` (suppliers) and `?side=customer`.
- Shows per party: Lines, OTIF, On time, vs first promise, In full, Avg days late, Avg lead time, Overdue, Re-promised, Unconfirmed orders; and a line list (Order, party, Item, Requested, Promised, Delivered, Qty, Days late, State).
- Agent: `GET /api/inventory/delivery-performance?side=supplier|customer&from&to[&asOf]` — orders issued in the range. Each line is measured against its promised date, else its requested date; "vs first promise" stops re-dating from hiding lateness. Export: yes. (app/api/inventory/delivery-performance/route.ts) Rules in chapter 30.

**Production Performance**
- Answers: "Are manufacturing orders and job work on time and on yield? Why were they late? What was downtime?"
- Tabs: Manufacturing orders (On time, Avg days late, Overdue orders, Yield, Scrap cost, why orders were late, why output was rejected; Order, Item, Planned start, Actual start, Due, Finished, Days late, Reason, State), Downtime (by work centre and reason; a person can log downtime here), Job work (Job worker, Orders, On time, vs first date, Avg days late, Overdue, Yield, Wastage).
- Agent: `GET /api/production/performance?from&to[&asOf]` — an order is in range by its due date (else finish); an open overdue order is always included. Export: yes (the tab shown). (app/api/production/performance/route.ts)

**Delivery Risk**
- Answers: "What is running late that threatens a customer order?"
- Shows: open late job work, purchase orders and manufacturing orders, grouped by the Sales Order they are for (or "Not linked to a Sales Order"), critical before warning.
- Agent: `GET /api/inventory/alerts`. **Freshness: alerts are written by a daily morning job**, so a date changed today may not show until the next run. Export: yes. (app/api/inventory/alerts/route.ts, inngest/functions/chase.ts)

**Open Purchase Orders / Expected Bills / Open Bills** (group "Purchasing")
- Open Purchase Orders (`/accounting/reports/open-pos`) — "What have we ordered and not yet received?": PO #, Supplier, Date, Status, Remaining value. Lines closed short count as no longer expected. `GET /api/inventory/procurement-reports?type=open-pos`.
- Expected Bills (`/accounting/reports/expected-bills`) — "Goods received but not billed (GR/IR accrual)": Receipt #, Supplier, Date, Received, Billed, Awaiting bill. `type=expected-bills`.
- Open Bills (`/accounting/reports/open-bills`) — "Unpaid native supplier bills": Bill #, Supplier, Due, Total, Open (overdue in red). `type=open-bills`. Native posted bills only.
- All export. (app/api/inventory/procurement-reports/route.ts)

**Open Sales Orders / Awaiting Invoicing / Open Invoices** (group "Sales")
- Open Sales Orders (`/accounting/reports/open-sos`) — "What have customers ordered that we have not shipped?": SO #, Customer, Date, Status, Remaining value. `GET /api/inventory/sales-reports?type=open-sos`.
- Awaiting Invoicing (`/accounting/reports/awaiting-invoicing`) — "Shipped but not invoiced": Shipment #, Customer, Date, Sale value, Invoiced, Awaiting invoice. `type=awaiting-invoicing`.
- Open Invoices (`/accounting/reports/open-invoices`) — "Unpaid native customer invoices": Invoice #, Customer, Due, Total, Open. `type=open-invoices`. Native posted invoices only; for a synced org use section C.
- All export. (app/api/inventory/sales-reports/route.ts)

**Reorder Suggestions** — `/supply-chain/reorder`.
- Answers: "What should we buy now?"
- Shows: Item, Status, On hand, Expected, Committed, Available, Minimum, Suggested qty (rounded up to the supplier's minimum order), Est. cost, Lead time.
- Agent: `GET /api/inventory/reorder-suggestions`. Export: Excel. "Create PO" opens an empty purchase order. (app/(app)/supply-chain/reorder/page.tsx)

### G. Resources (Resources module; what a person sees depends on their scope, chapter 61)

| Report | Answers | Screen | Agent route | Export |
|---|---|---|---|---|
| My hours | "Where did my hours go, this week, what is coming?" | `/resources/my-reports` | `GET /api/resources/me/report?today&weeksBack&weeksAhead` | yes |
| Team reports — Project | "Planned vs logged per project" (Planned, Logged, Pending, Variance, % used, Cost for admins) | `/resources/reports` | `GET /api/resources/me/reports/project?from&to` | yes |
| Team reports — Employee | "Per person: capacity, planned, logged, utilisation" (Person, Designation, Manager, Capacity, Planned, Logged, Pending, Draft, Utilization, Cost for admins) | `/resources/reports` | `GET /api/resources/me/reports/employee?from&to` | yes |
| Timesheet Compliance | "Who has not handed in time, and what is waiting for approval?" (Person, Week, Expected, Handed in, Short by, Awaiting approval) | `/resources/compliance` | `GET /api/resources/compliance?endDate&weeks` (weeks up to 26) | no |
| Utilization | "Capacity vs planned vs actual vs billable" (Resource, Capacity (h), Planned, Actual, Billable, Leave (h), Utilization) | `/resources/utilization` | `GET /api/resources/utilization?from&to[&resourceId]` | no |
| Hours Over Plan | "Where did logged hours exceed plan, or go unplanned?" (person, booking, status Open/Answered/Closed, response) | `/resources/enquiries` | `GET /api/resources/enquiries?status=open|answered|closed|all` | no |
| Resource Cost | "Labour cost by project, person or month" (Hours, Approved/Posted/Pending h and cost, Total cost) | `/resources/cost` | `GET /api/resources/cost-report?from&to&groupBy=assignable|resource|month` | Excel |
| Machine Utilisation | "Hours run vs hours available, and downtime" (Machine, Run, Available, Utilisation, Unplanned, Planned, Running cost and Depreciation for admins) | `/resources/machines` (also needs Manufacturing) | `GET /api/resources/machines/report?from&to` | no |

Rules: labour cost and pay-derived figures appear only for organisation admins; Resource Cost refuses anyone else. (app/api/resources/cost-report/route.ts) An "est." mark means capacity came from the person's current daily capacity rather than dated contracted hours; a machine's utilisation reads "not stated" when available hours are not on record for every day. (components/resource-utilization-report.tsx, components/machine-utilisation-report.tsx) Detail in chapters 60 and 62.

### H. For agents only: the `analyze` tool
`POST /api/pax-console/analyze` with `dataset` `receivables` (as-at `asOf`) or `payments` (`from`, `to`), optional `groupBy` (receivables: stage, customer, project, currency, bucket, escalated_to, escalation_type, disputed, type; payments: day, month, customer, method, currency), `filters`, `limit`, `withRows`. It uses the same ageing engine as the receivables reports, respects the user's rep scope, excludes deleted invoices and never adds currencies. Use it for "total receivables by stage / by customer" instead of reading thousands of invoices. (app/api/pax-console/analyze/route.ts, lib/pax/analysis.ts)

## Choosing the right report

| The accountant asks | Use | Notes |
|---|---|---|
| "Who owes us money / how old is our debt?" (synced org) | Receivables reports, Aging by Customer, or `analyze` grouped by bucket | Per currency. |
| Same, native books | Aged Receivables (section B) | Home currency. |
| "Ageing exactly as QuickBooks shows it" | Reporting → AR Ageing | Provider figure. |
| "Receivables by stage / disputed / escalated" | `analyze` with `groupBy` stage, disputed, escalated_to | |
| "What did we invoice last quarter by customer?" | Receivables → Sales by Customer (Custom period) | Net of credit notes. |
| "Cash collected last month" | `analyze` dataset payments, groupBy month | |
| "What do we owe suppliers and when is it due?" | Aged Payables (native) or Reporting → AP Ageing (synced); Cash Requirements for timing | See the Payables reports caution. |
| "P&L / Balance Sheet / Trial Balance" | Native statements (chapter 13) or Reporting workspace for a synced org | Never quote one as the other. |
| "This year vs last year" | Profit & Loss with Compare to = previous year | Native only. |
| "P&L by department / profit centre" | P&L with columns by class or location (native); Management P&L (QuickBooks) | |
| "How much tax do we owe?" | Sales Tax Liability | |
| "Are we on budget?" | Budget vs Actual | Needs a budget. |
| "Unrealised FX gain or loss" | Currency Exposure | |
| "Stock value now" | Stock Valuation | Current only. |
| "Stock value at a past date / does stock agree with the books?" | Stock vs GL (as at) | |
| "Movements of one item" | Item Ledger | |
| "Recall: where did this batch go?" | Lot Traceability | |
| "What should we reorder?" | Reorder Suggestions or Stock Status | |
| "Goods received not invoiced (GR/IR)" | Expected Bills | |
| "Shipped but not billed" | Awaiting Invoicing | |
| "Open orders" | Open Purchase Orders / Open Sales Orders | Currency caveat. |
| "Supplier on-time delivery" | Supplier Delivery Performance | |
| "What is running late?" | Delivery Risk | Daily refresh. |
| "Manufacturing efficiency, scrap, downtime" | Production Performance; Machine Utilisation | |
| "Credits issued and why; manual journals" | Credits & Adjustments | |
| "Whole-business snapshot" | Executive Overview or Accounting dashboard | |
| "Timesheets missing / team utilisation / labour cost" | Timesheet Compliance / Utilization or Team reports / Resource Cost | Cost: admins only. |

## What a good report answer contains
- **The as-at date or the period**, in the user's date format, and which report it came from ("Aged Receivables as at 30 Nov 2026").
- **A currency on every total.** One total per currency; never add currencies; say when a screen reports only one currency.
- **Document numbers and party names**, never internal record ids, reference numbers used by the system, routes or field names.
- **Counts beside amounts** ("12 invoices, 3 customers").
- **Ageing where it matters**: how much is current and how much is over 30, 60, 90 days.
- **Source and freshness**: our ledger, the receivables register, or QuickBooks/Xero live; for a synced org, when it last synced; for Delivery Risk, that alerts refresh daily; if a result was cut off, say so.
- **What was excluded**: deleted invoices, invoices dated after the as-at date, closed-short lines, unmapped lines, other currencies.
- **A link to the screen** a person can open to check the figure.

## Ask the user when
- The question does not say a date or period: ask, or state the default you used (today; this fiscal year to date).
- The org is synced and the user asks for a statement: ask whether they want the QuickBooks/Xero figure (Reporting workspace) — our native statement will refuse or be empty.
- More than one currency is open and they ask for "the total": ask which currency, or give one total per currency.
- "Ageing" could mean by due date or by invoice date, or by customer vs by project: ask if it matters.
- They ask for labour cost or pay-related figures and are not an admin: tell them it needs an admin.
- A report looks empty or wrong (Payables reports, a stale Delivery Risk, a cut-off Item Ledger): say so and offer the alternative report rather than guessing.

## Never do
- Never show record ids, internal references, API routes or code field names to the user.
- Never add amounts in different currencies, or present an older list's mixed-currency total as one figure.
- Never present a QuickBooks or Xero report as our ledger, or our ledger as theirs.
- Never quote a figure from the bible; every number comes from a tool call.
- Never include deleted invoices or invoices dated after the as-at date in a receivable.
- Never present a cut-off, failed or still-loading result as complete.
- Never quote a stock valuation as "as at" a past date; Stock Valuation is the current position only.

## Known gaps, not built
- **Payables Reports screen**: AP Aging and Cash Requirements routes return different field names from what the screen reads, and the Supplier Performance route does not exist (verified in code, not in a browser). (app/(app)/payables/reports/page.tsx, app/api/payables/reports)
- Payables AP Aging and the native Open Bills/Invoices lists compute "overdue" against the UTC date, which can be a day out for users far from Greenwich. (app/api/payables/reports/ap-aging/route.ts, app/api/inventory/sales-reports/route.ts)
- Executive Overview uses the calendar year and the UTC date, not the fiscal year. (app/api/reports/executive-overview/route.ts)
- Stock Valuation and Stock Status have no as-at date. Receivables sales views, rep performance and payables performance have no export and no dedicated route.
- Timesheet Compliance, Utilization, Hours Over Plan, Machine Utilisation, Executive Overview and the dashboards have no export.
- No scheduled or emailed reports; no report builder beyond columns, compare-to and saved views (chapter 13).
- The AR Report (printable) shows the dominant currency only.

## Discrepancies
- `CLAUDE.md` does not mention the Payables Reports field mismatch or the missing Supplier Performance route; the code does (see Known gaps).
- The Reporting workspace lists Xero-only Executive Summary and Bank Summary in code but not in the menu.
