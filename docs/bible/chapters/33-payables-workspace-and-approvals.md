---
id: payables-workspace-and-approvals
title: Payables workspace, bill approval, payment runs, supplier queries and the Payables insight screens
modules: [payables, manufacturing, accounting]
code: [app/(app)/payables/workspace/page.tsx, app/(app)/payables/approval-inbox/page.tsx, app/(app)/payables/workflow-rules/page.tsx, app/(app)/payables/smart-views/page.tsx, app/(app)/payables/tasks/page.tsx, app/(app)/payables/expense-transactions/page.tsx, app/(app)/payables/performance/page.tsx, app/(app)/payables/reports/page.tsx, app/(app)/payables/settings/page.tsx, app/(app)/payables/bills, app/(app)/payables/payment-runs, app/(app)/payables/supplier-queries/page.tsx, app/approver/[token]/page.tsx, app/api/payables, app/api/approver, app/api/approvals, app/api/settings/approval-thresholds/route.ts, lib/inventory/approvals.ts, lib/bill-attachments.ts, lib/approval-pdf.ts, lib/payables/transactions.ts, lib/accounting/documents.ts, lib/qbo-ap-sync.ts, lib/xero-ap-sync.ts, lib/sage-ap-sync.ts, components/approvals-console.tsx, components/sidebar.tsx]
---
# Payables workspace, bill approval, payment runs and supplier queries

Verified by reading the code on 2026-12-16. Nothing in this chapter was clicked through in a browser.

## What this is
The Payables module is a **workflow layer over bills that already exist**. It does not create bills and it does not pay them. A bill is created in one of two places (chapter 30 and chapter 11): natively through Accounting, New, Bill, which posts to the ledger and then copies itself into the Payables list; or by the QuickBooks / Xero / Sage sync, whose ledger stays in that system. Payables then lets a team review the bill, send it to an approver, mark it ready to pay, group it into a payment run, and raise questions with the supplier. (app/api/payables/bills/route.ts, lib/accounting/documents.ts `bridgeNativeBill`)

The posting side (purchase orders, receipts, matching, bill payments) is in **chapter 30, Purchasing and Payables**. Read that first; this chapter does not repeat it.

There are **two unrelated approval systems** in the app. Keep them apart:
1. **Bill approval in Payables** (this chapter's main subject): a status on each bill, moved by buttons and by an external approver's email link. Approving a bill posts nothing and pays nothing.
2. **Maker-checker approval of stock postings** (Accounting, Approvals): a goods receipt, shipment, manufacturing completion, job-work dispatch or timesheet batch above a threshold is held unposted until a different admin approves it. Covered briefly in section 14. (lib/inventory/approvals.ts, app/api/approvals)

## Vocabulary (words the screens use)
- **Status** on a bill in Payables (stored as `workflow_status`): Synced from Accounting, Pending Review, Pending Approval, Approved, Rejected, On Hold, Ready for Payment, Scheduled, Paid. This is the Payables workflow position, NOT whether the bill is paid.
- **Payment status** (stored as `accounting_payment_status`, shown as "accounting status" in some screens): Unpaid, Partially Paid, Paid, Voided. This comes from the ledger (native) or the provider (synced). It is the only reliable answer to "is it paid?". (lib/accounting/documents.ts, lib/qbo-ap-sync.ts)
- **Approval status** (stored as `approval_status`): set to Approved or Rejected only by the in-app Approve and Reject buttons. The external approver link does not set it. (app/api/payables/bills/[id]/approve/route.ts, app/api/approver/[token]/submit/route.ts)
- **Approver email**: the address an approval request is sent to, remembered on the bill. **Approval link / approver portal**: the private page an approver opens from that email, valid 7 days, no login.
- **Approval certificate**: a PDF stating who approved the bill and when, attached to the bill inside QuickBooks or Xero. "Push cert" sends it.
- **Payment run**: a named batch of bills planned to be paid together (number like `PR-RUN-<year>-<digits>`). Tracking only.
- **Supplier query**: the Payables equivalent of a customer dispute, a question about a bill or order.
- **Exception**: a bill On Hold or Rejected.

## Screens: where they are
Sidebar, Payables workspace (components/sidebar.tsx): Dashboard; OPERATIONS: Workspace, Approval Inbox, Supplier Queries, Payment Runs, Tasks, Workflow Rules; PAYABLES: Purchase Orders, Bills, Expense transactions, Suppliers; INSIGHTS: Smart Views, Performance, Payables Reports. `/payables/settings` is NOT in the sidebar; it is linked only from an empty-state message on Performance. `/payables` on its own opens the Dashboard. (app/(app)/payables/page.tsx, app/(app)/payables/performance/page.tsx)

Every `/payables` screen and `/api/payables` route needs the organisation to have the Payables module, except Suppliers, which is shared master data. (lib/modules.ts)

---

## 1. How a bill moves through Payables

### 1.1 Where a bill enters, and its first status
| How the bill was created | First status | Source shown |
|---|---|---|
| Native (Accounting, New, Bill; bill from receipts; converted PO) | **Pending Review** (already entered by someone with posting rights) | native |
| QuickBooks or Xero sync | **Synced from Accounting** | qbo / xero |
| Sage sync | **Synced from Accounting** | sage |
(lib/accounting/documents.ts `bridgeNativeBill`, lib/qbo-ap-sync.ts, lib/xero-ap-sync.ts, lib/sage-ap-sync.ts)

A QuickBooks or Xero re-sync **keeps a status a person has set**; it only rewrites a bill still at Synced from Accounting. It does update amounts, balance and payment status. (lib/qbo-ap-sync.ts, lib/xero-ap-sync.ts)

### 1.2 The actions, what each does, who may do it
| Action (button) | From status (enforced?) | Result | Who | Route (agent use) |
|---|---|---|---|---|
| Mark as Reviewed | screen shows it at Synced from Accounting / Pending Review; server accepts any status | Pending Approval | company admin or super admin | `POST /api/payables/bills/[id]/mark-reviewed` |
| Send for approval (email) | any | Pending Approval on every bill sent; approver email and "sent" time stored; system comment logged; email sent | **any member of the organisation** | `POST /api/payables/bills/[id]/send-for-approval` body `approverEmail`, optional `subject`, `message`, `includePortal`, `billIds[]` |
| Approve (in app) | screen shows it at Pending Approval; server accepts any status | Approved; approval status Approved; who and when stored; an approval history row; then tries to attach an approval certificate in QuickBooks/Xero | company admin or super admin | `POST /api/payables/bills/[id]/approve` body optional `comments` |
| Reject (in app) | screen: Pending Approval; server: any | **Pending Review** (not "Rejected"); approval status Rejected; history row with the reason | company admin or super admin; reason required (`comments`) | `POST /api/payables/bills/[id]/reject` body `comments` |
| Put On Hold | screen: Pending Approval; server: any | On Hold (the reason typed is not stored) | company admin or super admin | `POST /api/payables/bills/[id]/hold` |
| Resume | **only from On Hold** (enforced) | Pending Approval | company admin or super admin | `POST /api/payables/bills/[id]/resume` |
| Mark Ready for Payment | **only from Approved** (enforced); refused while the bill has a supplier query not Resolved or Closed | Ready for Payment | company admin or super admin | `POST /api/payables/bills/[id]/ready-for-payment` |
| Push cert | Approved, Ready for Payment, Scheduled or Paid (enforced); bill must have a QuickBooks or Xero id | attaches the approval PDF in the provider; stamps "certificate synced" only if a push succeeded | company admin or super admin | `POST /api/payables/bills/[id]/push-approval-cert` |
| Change status (bulk, Bills list) | any | sets any status typed | company admin or super admin | `PATCH /api/payables/bills/[id]` body `workflowStatus`, also `approverEmail`, `assignedApproverId` |
(each route file under app/api/payables/bills/[id]/)

Rules worth stating to a user:
- **Approving a bill in Payables posts nothing and pays nothing.** The bill was already in the ledger (native) or in QuickBooks/Xero (synced). (app/api/payables/bills/[id]/approve/route.ts)
- **No separation of duties for bill approval.** The same admin may enter, review and approve a bill; nothing refuses self-approval. (app/api/payables/bills/[id]/approve/route.ts)
- **There is no amount threshold for bills.** No bill is ever forced into approval by its amount (see Discrepancies on Payables Settings and Workflow Rules). (app/api/payables/bills/*, lib/inventory/approvals.ts)
- A bill becomes Ready for Payment only from Approved and only with no open supplier query. A query marked Rejected still counts as open. (app/api/payables/bills/[id]/ready-for-payment/route.ts)
- Status **Scheduled** and **Paid** have no writer in the code: nothing sets them automatically, not even when the bill is paid in the ledger or in QuickBooks. Only the bill update route (`PATCH /api/payables/bills/[id]`) could set them by hand; the Bills list's "Change status" menu does not offer them. Payment status is updated by the ledger/sync; the Payables status is not. (grep of app, lib, inngest; lib/accounting/documents.ts `syncNativeBillPaid`)

### 1.3 Sending a bill to an approver (step by step)
1. In Workspace (list view) or the Bills list, make sure the bill has an approver email (click "no email" on the row to type one; saving it needs an admin). (app/(app)/payables/workspace/page.tsx)
2. Press **Send** on the row, or tick several rows and press **Send for Approval** to send them as one batch to one approver.
3. The drawer pre-fills To, Subject ("[Action Required] Approve Bill …" or "[Action Required] N Bills Awaiting Approval") and an intro message. A switch "Include approval portal link" adds a "Review & Approve" button; switched off, the approver can only reply by email.
4. Send. Every bill in the batch moves to Pending Approval and gets a system comment "Approval request sent to …". The email is sent from the organisation's mailbox setting (`sendEmail`) and lists bill number, due date and open amount. If the email fails, the bills have ALREADY been moved to Pending Approval and the error says so. (app/api/payables/bills/[id]/send-for-approval/route.ts)

### 1.4 What the approver does (no login)
The approver opens `/approver/<link>` (public; listed in middleware). They see each bill with supplier, dates, lines, totals and the non-internal comments; they decide **Approve** or **Reject per bill** (a reason is required for each rejection) and may post comments to one bill or all. (app/approver/[token]/page.tsx, app/api/approver/[token]/*)
- Approve moves the bill to **Approved**; reject moves it to **Rejected** (not Pending Review, unlike the in-app Reject). The decision is recorded as a comment ("Bill approved by …"). (app/api/approver/[token]/submit/route.ts)
- Every bill in the link must be decided in one submission. A link can be used once; afterwards it shows the conversation read-only. It expires after 7 days. (app/api/approver/[token]/route.ts, submit/route.ts)
- The person who sent the request is emailed a summary; if unknown, the approver is. (submit/route.ts)
- An approval through the link does **not** set the approval status, does not record who approved in the approval history, and does **not** push an approval certificate. Push cert can be pressed afterwards in Workspace. (submit/route.ts, push-approval-cert/route.ts)
- Rate limits: 60 page loads per minute and 10 submissions per 10 minutes per network address. (app/api/approver/[token]/route.ts, submit/route.ts)

### 1.5 Comments on a bill
Each bill has an Activity & Comments thread with four kinds: Internal (team only), Approver, System and Email. Internal comments are never shown to the approver. Any member may post (`POST /api/payables/bills/[id]/comments` body `body`, `channel`; read with GET). (app/api/payables/bills/[id]/comments/route.ts, app/api/approver/[token]/route.ts)

---

## 2. Workspace (`/payables/workspace`)
**For:** the daily working screen for bills in the Payables workflow, like the Collections Board for receivables.

**What the accountant does:**
1. Press **Sync from QBO** to pull suppliers and bills from the connected system (despite the label it runs Xero too, whichever is connected; refused with a message if neither is). It reports "N new, N updated". (app/api/payables/sync/route.ts)
2. Read the **Cards** view: five columns, Needs Review (Synced from Accounting + Pending Review), Awaiting Approval, Approved, Ready to Pay (Ready for Payment + Scheduled), Paid. Each card is one supplier in that column with its bills, total open, oldest due date, overdue count and an ageing bar (Current, 1–30, 31–60, 61–90, 90+ days).
3. Switch to **List** for one row per bill: Bill #, Supplier, Due (with "+N d" overdue), Amount, Status, Cert (Push cert / synced time), Approver email (editable), Last sent, Send, Comments, open.
4. Search by supplier or bill number; filter by stage; tick rows and **Send for Approval** as a batch.
(app/(app)/payables/workspace/page.tsx)

**Data shown:** the header counts bills and totals per currency (never adds currencies) and counts exceptions "(on hold / rejected)".

**Things the screen does that an agent must know:**
- A bill with nothing left to pay is hidden unless its status is Paid. Since nothing sets Paid automatically, **a fully paid bill normally just disappears** from Workspace. (workspace/page.tsx `filtered`)
- **On Hold and Rejected bills appear in no column.** They are only counted in the header. Use Smart Views (On hold, Rejected) or the Bills list to find them. (workspace/page.tsx `STAGES`)
- Bill number links open the Payables bill page `/payables/bills/[id]`.

Routes: `GET /api/payables/bills` (query `workflowStatus`, `supplierId`, `search` (internal bill number only), `dueBefore`, `dueAfter`), `POST /api/payables/sync`, plus the bill actions in section 1. (app/api/payables/bills/route.ts)

## 3. Bill page in Payables (`/payables/bills/[id]`)
Opened from Workspace, Bills, Smart Views. Shows the bill, its lines, supplier, open supplier queries and approval history. Buttons appear by status: Mark as Reviewed; Approve / Reject / Put On Hold (at Pending Approval); Mark Ready for Payment (at Approved); Resume (at On Hold); Add to Payment Run (at Ready for Payment); Download PDF; Raise query; push approval note. A native bill also links to its ledger document. (app/(app)/payables/bills/[id]/page.tsx)

Data route: `GET /api/payables/bills/[id]` returns the bill, lines, supplier, open queries and approval history. (app/api/payables/bills/[id]/route.ts)

Several of this page's buttons do not work as labelled; see Known gaps (Reject, Raise query, Add to Payment Run, push approval note).

## 4. Approval Inbox (`/payables/approval-inbox`)
**Intended for:** one list of items waiting for the signed-in person's decision, with tabs All / Purchase Orders / Bills / Payment Runs, days waiting, amount, View / Approve / Reject.

**What it really holds:** the route returns pending rows of the Payables approval table. The only code that creates a pending row is **submitting a Payables purchase order** (the `/payables/purchase-orders` system, not the trade PO of chapter 30). Sending a bill for approval does not create one, and payment runs never do. Admins see every pending row; other users only rows assigned to them. (app/api/payables/approval-inbox/route.ts, app/api/payables/purchase-orders/[id]/submit/route.ts)

**It does not work today:** the screen expects fields the route does not send (a status, a currency, short type names), so it shows "No pending approvals" even when rows exist, and its Approve / Reject buttons call routes that do not exist. To decide a Payables PO use its own page (`POST /api/payables/purchase-orders/[id]/approve` or `/reject`). To find bills awaiting approval use Workspace's Awaiting Approval column or Smart Views, Pending approval. (app/(app)/payables/approval-inbox/page.tsx)

Route: `GET /api/payables/approval-inbox`.

## 5. Workflow Rules (`/payables/workflow-rules`)
**Intended for:** admin-defined routing: a rule name, a type (Purchase Request, Purchase Order, Bill, Payment Run), conditions (Threshold Amount, Supplier Type) and an approver role or user, with an on/off switch.

**What it does:** rules are stored (`ap_workflow_rules`, admin-only writes) but **no code reads them**; nothing is routed, held or assigned by a rule. In addition the screen cannot save: it sends short type names the route refuses, and the threshold, supplier type and approver fields are not part of what the route stores; the on/off switch sends a field the route ignores. (app/(app)/payables/workflow-rules/page.tsx, app/api/payables/workflow-rules/route.ts, [id]/route.ts; grep shows no other reader)

Routes: `GET/POST /api/payables/workflow-rules` (body `name`, `entityType` one of `purchase_request|purchase_order|bill|payment_run`, `isActive`, `conditionsJson`, `stepsJson`, `priority`), `PATCH/DELETE /api/payables/workflow-rules/[id]`.

## 6. Smart Views (`/payables/smart-views`)
**For:** ready-made filters over all Payables bills, in four groups, each with a live count:
- IMMEDIATE ACTION: Due today, Due this week (next 7 days), Overdue bills, Pending approval.
- AGING BUCKETS: 1–30, 31–60, 61–90, 90+ days overdue.
- WORKFLOW: Needs review, On hold, Rejected, Ready for payment.
- RISK: Large bills (>10k), Partially paid, No supplier assigned.
Pick a view on the left; the right shows up to the first 50 matching bills (supplier, bill number, status, due or days overdue, amount), each opening the bill page. Read-only. (app/(app)/payables/smart-views/page.tsx)

Rules of the views: due/overdue views count only bills whose payment status is Unpaid (Partially Paid bills are not "overdue" here); "Large bills" compares the open balance to 10,000 **in whatever currency the bill is in**; dates are compared as instants, so near midnight a bill can land a day off. (smart-views/page.tsx)

Route: `GET /api/payables/bills`.

## 7. Tasks (`/payables/tasks`)
**Intended for:** Payables action items, filter All / Pending / Completed. **What it shows:** the organisation's general task list (the same one Receivables uses, tasks tied to customers/invoices), because the route ignores the "payables" scope. Read-only: the **New Task** button does nothing and tasks cannot be ticked here. (app/(app)/payables/tasks/page.tsx, app/api/tasks/route.ts)

Route: `GET /api/tasks`.

## 8. Expense transactions (`/payables/expense-transactions`)
**For:** every supplier-side document of the organisation in one list, each row naming its payee, as QuickBooks' "Expense transactions": Bills, Expenses, Vendor credits, Bill payments, Purchase orders (both kinds) and Goods receipts. Same list, columns, Customize / Print / Export as a supplier's own transaction tab (chapter 30 section 10). Buttons: **Pay bills** (opens Bills) and **New bill** (opens Accounting, New, Bill). Native bills open their ledger page; synced bills open the Payables bill page. (app/(app)/payables/expense-transactions/page.tsx, app/api/payables/transactions/route.ts, lib/payables/transactions.ts)

Expenses, vendor credits and bill payments appear only for native books; a synced organisation has no local copy of them. (lib/payables/transactions.ts)

Route: `GET /api/payables/transactions`.

## 9. Performance (`/payables/performance`)
**For:** a one-page view of Payables health, period "This month" or "Last 7 days". Cards: Total Open AP and Overdue (per currency), Paid in the period, Pending Approval count, Ready for Payment count; Workflow Status breakdown; Aging Distribution (counts, not money); Blocked Bills; Supplier Exposure (top 15 suppliers by open payables with overdue % and average days overdue). Read-only. (app/(app)/payables/performance/page.tsx)

Caveats: "Paid in the period" uses the bill's last-updated time as the payment date, so a re-sync or any edit moves a paid bill into the current period; the supplier ranking adds balances of different currencies together to sort. (performance/page.tsx)

Route: `GET /api/payables/bills`.

## 10. Payables Reports (`/payables/reports`)
Three tabs, each with CSV export:
- **AP Aging**: per supplier, open balance in Current / 1–30 / 31–60 / 61–90 / 90+ days past due. Includes every bill whose payment status is not Paid. (app/api/payables/reports/ap-aging/route.ts)
- **Cash Requirements**: bills Approved, Ready for Payment or Scheduled and not Paid, grouped Overdue / Due in 7 / 8–14 / 15–30 / 31–60 / 60+ days. A bill with no due date counts as due today. (app/api/payables/reports/cash-requirements/route.ts)
- **Supplier Performance**: billed, paid, outstanding, average days to approve, open queries. **Its route does not exist**, so this tab always fails to load. (app/(app)/payables/reports/page.tsx)

Caveats, verified by reading: both routes add balances of different currencies into one total; ageing uses the UTC date; both screens read field names the routes do not return (rows/totals are named differently), so the on-screen figures may be blank or wrong. **For any figure, call the route, or better the ledger reports** (Accounting, Reports, Aged Payables; chapter 13), which are per currency and as-at a date. (app/(app)/payables/reports/page.tsx, the two routes)

Routes: `GET /api/payables/reports/ap-aging` (returns `suppliers[]` with `current`, `days_1_30`, `days_31_60`, `days_61_90`, `days_90_plus`, `total`, plus `totals`), `GET /api/payables/reports/cash-requirements` (returns `buckets[]` with `label`, `total`, `count`, `bills`, plus `grandTotal`, `asOf`).

## 11. Payables Settings (`/payables/settings`)
Tabs:
- **General**: Default Currency, Default Payment Terms, Approval Required Threshold ("Bills above this amount require approval before payment"), and four email-notification switches (New Bill Received, Approval Required, Item Rejected, Payment Processed). **The route this tab reads and saves does not exist**: it always shows its built-in defaults, Save always fails, and nothing anywhere enforces the threshold or sends those notifications. (app/(app)/payables/settings/page.tsx; no app/api/payables/settings)
- **Workflow Rules**: a second copy of section 5, with the same problems.
- **Sync**: explains that suppliers, bills, chart of accounts, items, tax rates and dimensions sync together with receivables data, and links to Settings, Integrations.

## 12. Payment runs (`/payables/payment-runs`, `/payables/payment-runs/[id]`)
Chapter 30 states the essential fact: **a run never pays anything.** What the screens and routes allow:
1. **New run** (admin): created as Draft in the organisation's home currency, total 0. (app/api/payables/payment-runs/route.ts)
2. List screen: cards Draft, Pending Approval, Approved, Posted (counts and totals), and a table Run #, Currency, Scheduled Date, Bills, Total Amount, Status, Created By, Approved By, Created; filter by scheduled date. (app/(app)/payables/payment-runs/page.tsx)
3. Add bills (admin, Draft only): each bill is added at its current open balance and the run total is recomputed. The route accepts **any** bill of the organisation: it does not check that the bill is Ready for Payment, unpaid, or in the run's currency. (`PATCH /api/payables/payment-runs/[id]` body `addBillIds[]`, `removeBillId`, `scheduledPaymentDate`, `notes`) (app/api/payables/payment-runs/[id]/route.ts)
4. **Approve** (admin): sets Approved from **any** status, records who and when. (`POST …/[id]/approve`)
5. **Schedule** (admin): only from Approved; needs `scheduledPaymentDate`. (`POST …/[id]/schedule`)
6. **Cancel** (admin): only Draft or Pending Approval (`DELETE …/[id]`).
- Nothing moves a run to Pending Approval or Posted, and nothing changes the bills' statuses or payment status. (app/api/payables/payment-runs/*)
- The run detail screen's own buttons (Submit, Approve, Cancel, Schedule, Add bills, remove a bill) call routes or bodies the server does not have or refuses, so the detail screen cannot change a run today; only the routes above, called correctly, can. (app/(app)/payables/payment-runs/[id]/page.tsx)

To actually pay a bill, record a Bill Payment (native books; chapter 11 and the playbook `pay-a-supplier-bill.md`) or pay it in QuickBooks/Xero (synced books).

## 13. Supplier queries (`/payables/supplier-queries`)
**For:** questions about a supplier's bill or order (the Payables side of a dispute).
1. **Raise query**: the screen asks for Supplier, Category (Missing PO, Incorrect Amount, Duplicate Bill, Wrong Tax, Goods Not Received, Other), Reason and Assigned to. The route requires only a category; status starts Open. (app/(app)/payables/supplier-queries/page.tsx, app/api/payables/supplier-queries/route.ts)
2. Open a query in its drawer and **Resolve** with a resolution text while it is Open or Under Review; the resolver and time are stored. (supplier-queries/page.tsx, app/api/payables/supplier-queries/[id]/route.ts)
3. Statuses: Open, Under Review, Resolved, Rejected, Closed. Any member may create or update a query. (app/api/payables/supplier-queries/[id]/route.ts)
4. A query linked to a bill blocks that bill from Ready for Payment until it is Resolved or Closed (section 1.2).

Routes: `GET /api/payables/supplier-queries` (query `status`, `supplierId`, `billId`), `POST` (body `category` required; `supplierId`, `billId`, `purchaseOrderId`, `reason`, `assignedToUserId`, `source`), `GET/PATCH /api/payables/supplier-queries/[id]` (body `status`, `resolution`, `assignedToUserId`, `reason`).

## 14. Maker-checker approval of stock postings (Accounting, Approvals)
Not part of the Payables module, but it is the one place where an approval **holds a posting**. `/accounting/approvals` lists requests waiting (Job Work dispatch, Manufacturing Order completion, Goods Receipt, Shipment, timesheet batch) with requester and amount, and a thresholds panel. (components/approvals-console.tsx)
- A goods receipt, shipment or production completion whose value reaches the organisation's threshold, or whose type is set to always require approval, is **not posted**; it waits here. Job Work dispatch waits by default even when no threshold was ever set. (lib/inventory/approvals.ts)
- Only a company admin may approve or reject, **never the person who requested it**; a reason is required to reject. Approving runs the original posting; a request is claimed so it cannot post twice. (app/api/approvals/[id]/approve/route.ts, reject/route.ts)
- Thresholds can be set for Job Work dispatch, Production build, Goods Receipt and Shipment (admin, `PUT /api/settings/approval-thresholds` body `entityType`, `thresholdAmount`, `alwaysRequire`). **Bills have no threshold here.** (app/api/settings/approval-thresholds/route.ts)
Routes: `GET /api/approvals`, `POST /api/approvals/[id]/approve`, `POST /api/approvals/[id]/reject` (body `reason`). Details per document type: chapters 30, 31, 41, 60.

## 15. Bill capture and upload
**There is no bill capture in Payables**: no upload, no OCR, no reading of a supplier's PDF. Payables refuses to create bills at all (`POST /api/payables/bills` returns 405 with "Bills are created in Accounting → New → Bill"). A file can be attached to a native bill as a document attachment from the bill form (chapter 11). The playbook `bill-from-uploaded-document.md` describes how an agent turns a supplier document into a bill through Accounting. The only "upload" in Payables is the approval certificate pushed TO QuickBooks/Xero. (app/api/payables/bills/route.ts, lib/bill-attachments.ts)

## Native bills versus QuickBooks / Xero bills in Payables
- Both kinds appear in the same Payables lists and go through the same statuses. (app/api/payables/bills/route.ts)
- **Native**: the ledger is ours. Amounts and payment status follow the posted bill and its payments. Edit, delete and pay it in Accounting (chapter 11). Push cert is refused: it has no QuickBooks/Xero id. (lib/accounting/documents.ts, push-approval-cert/route.ts)
- **Synced**: the provider is the book of record. Amounts and payment status change only when the sync runs. Approving here does not approve or pay anything in QuickBooks/Xero; only the certificate PDF is attached there. (lib/qbo-ap-sync.ts, lib/bill-attachments.ts)
- Download PDF fetches the provider's own PDF for a synced bill. (app/api/payables/bills/[id]/pdf/route.ts)

## Rules the system enforces (summary)
- Payables never creates a bill. (app/api/payables/bills/route.ts)
- Approve, reject, hold, resume, mark reviewed, ready for payment, push cert, bill PATCH, payment-run create/edit/approve/schedule/cancel and workflow-rule writes need company admin or super admin. (each route)
- Sending for approval, commenting and supplier queries are open to any member. (send-for-approval, comments, supplier-queries routes)
- Resume only from On Hold; Ready for Payment only from Approved and with no open query; push cert only from Approved or later and only for a QuickBooks/Xero bill. (resume, ready-for-payment, push-approval-cert routes)
- An approval link: 7 days, one submission, every bill decided, reason for each rejection. (app/api/approver/[token]/submit/route.ts)
- Payment runs: edit only in Draft; schedule only from Approved; cancel only Draft or Pending Approval. (app/api/payables/payment-runs/*)
- Maker-checker: requester cannot approve own request; admin only. (app/api/approvals/[id]/approve/route.ts)

## What it reads and writes
`ap_bills`, `ap_bill_lines`, `ap_bill_comments`, `ap_approvals`, `ap_approval_tokens`, `ap_supplier_queries`, `ap_workflow_rules`, `payment_runs`, `payment_run_items`, `tasks`, `pending_approvals`, `approval_thresholds`, `audit_events` (events such as `bill_approved`, `bill_rejected`, `bill_on_hold`, `bill_ready_for_payment`, `payment_run_approved`). Column lists: docs/bible/generated/schema.md.

## Ask the user when...
- They say "approve this bill": ask whether they mean the Payables approval (a status, nothing posts) or that the bill should be entered/posted in the books.
- They ask whether a bill is paid: answer from payment status, and say which system holds it; never from the Payables status.
- The approver's email is not on the bill, or more than one approver could apply. Never pick an approver.
- They want to send several bills in one approval email: confirm they all go to the same approver and that a single decision page covering all of them is what they want.
- A bill is On Hold or Rejected and they want it moved on: ask why it was stopped (the hold reason is not stored) and what changed.
- A bill has an open supplier query and they want it Ready for Payment: ask whether the query is resolved.
- They ask to "pay" a payment run: explain that runs do not pay; ask whether to record bill payments in Accounting (native) or pay in QuickBooks/Xero.
- They ask to set an approval threshold or rule for bills: explain it is not enforced today and ask how they want to proceed (for example sending each bill for approval by hand).

## Never do
- Never tell a user that approving a bill in Payables paid it, posted it, or approved it in QuickBooks/Xero.
- Never set a bill's status with the bulk "Change status" or the bill PATCH to skip approval (for example straight to Approved, Scheduled or Paid) unless the user asks for exactly that and understands it bypasses review.
- Never send a bill for approval to an address the user did not give you.
- Never present a figure from Payables Reports, Performance or Smart Views as the payables balance; use the ledger's Aged Payables or a tool call, per currency.
- Never add currencies together.
- Never tell a user a payment run has paid, scheduled with the bank, or posted anything.
- Never claim a Workflow Rule or the Payables Settings threshold is routing or holding bills.
- Never show the user an approval link token, a bill's internal id, a route or a field name; name the bill by its number and supplier.
- Never try to create a bill through Payables; use Accounting, New, Bill (chapter 11).

## Known gaps (found by reading, not clicked through)
- **Approval Inbox** never shows items and its buttons call missing routes. (app/(app)/payables/approval-inbox/page.tsx)
- **Workflow Rules** cannot be saved from either screen and are never evaluated. (workflow-rules/page.tsx, settings/page.tsx)
- **Payables Settings, General** reads and saves a route that does not exist; the threshold and notifications are not implemented. (settings/page.tsx)
- **Tasks** shows the organisation-wide task list, cannot create or complete tasks. (tasks/page.tsx)
- **Payables Reports**: Supplier Performance has no route; AP Aging and Cash Requirements screens read different field names than the routes return; totals mix currencies. (reports/page.tsx, reports routes)
- **Payment run detail screen** calls missing routes (submit, cancel, add bills by POST, remove bill) and schedules with no date; nothing creates Pending Approval or Posted; adding a bill is not checked for status, currency or payment. (payment-runs/[id]/page.tsx, payment-runs routes)
- **Bill page**: Reject sends the reason under a name the route does not read, so it is refused; Put On Hold drops the reason; Raise query sends no category, so it is refused but the screen shows nothing; "Add to Payment Run" calls a route that does not exist; the "push approval note" button only stamps a time and pushes nothing (Push cert in Workspace really pushes). (app/(app)/payables/bills/[id]/page.tsx, app/api/payables/bills/[id]/push-approval-note/route.ts)
- **Supplier queries**: the "Assigned to" picked on the screen is sent under a name the route ignores, so it is not saved. (supplier-queries/page.tsx)
- **Workspace** hides On Hold and Rejected bills from every column and hides paid bills; Scheduled and Paid statuses have no automatic writer.
- In-app Reject returns the bill to Pending Review, the approver link's reject sets Rejected; Smart Views and Workspace treat these differently.
- The approval email and the approver's decision email print a currency symbol only for GBP and EUR; every other currency shows "$". (send-for-approval/route.ts, approver submit/route.ts)
- If the approval email fails, the bills stay at Pending Approval anyway. (send-for-approval/route.ts)
- No bill threshold, no multi-step approval, no separation of duties for bills.

## Discrepancies
- Chapter 30 section 10 says synced bills move through statuses "via the `approval_status`". In the code the workflow position is `workflow_status`; `approval_status` is only set to Approved/Rejected by the in-app buttons. The generated schema's column comments are swapped: `workflow_status` is annotated with the payment statuses and `approval_status` with the workflow statuses (db/schema.ts comments, docs/bible/generated/schema.md).
- Chapter 30 section 10 says "Create (admin), approve, schedule (only from Approved)" for payment runs: true of the routes, but approve has no status check and the detail screen cannot perform these actions.
- Chapter 30 says send-for-approval "emails an approver; approve can push an approval certificate": true for the in-app Approve; the approver-link approval does not push one.
- `CLAUDE.md` describes Payables as "the workflow/approval layer over bills". The workflow exists; the configurable parts (rules, thresholds, settings, inbox) are screens without working back ends.
- The Workspace button says "Sync from QBO"; it also syncs Xero. (app/api/payables/sync/route.ts)
