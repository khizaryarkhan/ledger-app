---
id: accounting-core
title: Accounting core — the ledger, links, dimensions and the rules that protect them
modules: [accounting, receivables, payables]
code: [lib/ledger.ts, lib/accounting/documents.ts, lib/accounting/links.ts, lib/accounting/payments.ts, lib/accounting/reconcile.ts, lib/accounting/ledger-authority.ts, lib/accounting/system-accounts.ts, lib/accounting/account-types.ts, lib/accounting/numbering.ts, app/api/ledger, app/api/documents]
---
# Accounting core

## What this is
Prime Accountax keeps a native double-entry general ledger (GL). Every posted business document (invoice, bill, payment...) becomes one **journal entry** with balanced **journal lines**. Everything else the accountant sees (statements, ageing, open balances) is computed from those lines or from the **links** between documents. There is one writer of the ledger, `postJournalEntry`; every document type goes through it.

An organisation's books are either **native** (this ledger is the book of record) or **mirrored** from QuickBooks Online or Xero (their system is the book of record). This chapter is about the native ledger. Read chapter 11 for the document types and chapter 12/13 for periods, tax and reports.

## Vocabulary
- **Journal entry** (`journal_entries`): the header. `sourceType` says what it is (`Invoice`, `Bill`, `Payment`, `Manual`, `Closing`, `Reversal`, `Opening`, `Depreciation`, `StockCount`...). `status` is `Posted` or `Reversed`.
- **Journal line** (`journal_lines`): one debit OR one credit (never both, never neither), one account, plus dimensions.
- **docNumber**: the number the user sees (INV-0001). **entryNumber**: gap-free internal counter per org. **txnNo**: system "Transaction ID" (TXN-000123), shared by all types, never edited.
- **Dimensions** on a line: Class (`classId`), Location (`locationId`, a reporting dimension, NOT a stock warehouse), Cost centre (`costCentreId`), Project (`projectId`), and the **Name** (`nameType` Customer / Vendor / Employee + `nameId` + `nameLabel`).
- **Control account**: an account whose balance must equal a subledger: Accounts Receivable, Accounts Payable, inventory stock accounts, Payroll Clearing.
- **Link** (`transaction_links`): a directed, amount-carrying relationship between two documents (payment to invoice, PO to bill...). The *open balance* of an invoice or bill is derived from links, not from a stored flag.
- **Mirrored entry**: an entry whose `externalSource` (`qbo`/`xero`) is set. Not created by users.
- **Home currency**: `organisations.currency`. All ledger amounts are stored in home currency.

## How it works
1. A caller builds balanced lines (the document engine in `lib/accounting/documents.ts` does this for each document type, see chapter 11).
2. `postJournalEntry` runs, in order: **net the lines** (see below), **validate** (at least 2 lines, each line debit XOR credit and > 0, amounts rounded to cents, total debits = total credits within half a cent, every account exists in this org, is Active and is not a header account), **control-account check** (hand-entered sources only), **period lock check**, allocate the TXN number and the doc number, insert the header (retrying up to 3 times on a number collision), insert the lines. If the lines fail to insert, the header is deleted (compensating action; the database driver has no transactions).
3. After the entry exists, the document engine commits stock movements, creates links, mirrors invoices and bills into the Receivables / Payables modules (`invoices`, `ap_bills`), and writes an audit event.
4. Open balances come from `openDocsForParty`: the control-account line of each `Posted` Invoice (or Bill) for the party, minus the sum of `payment` and `credit` links pointing at it. Unapplied credits come from `availableCreditsForParty` (Payments / CreditNotes for customers, BillPayments / VendorCredits for suppliers, minus what was applied from them).
5. A correction is made by **editing in place** (rebuilding the lines of the same entry) or **deleting** the document. See "Edit and delete" below. The user-facing Reverse button was removed.

### Netting of lines (GL summarisation)
`netLines` runs inside `postJournalEntry` for every entry. Lines sharing the same account AND the same class, location, cost centre, project, name type, name id, currency and exchange rate are merged into one line (debit and credit summed and netted). A line that nets to zero is dropped. A group of one line is left untouched. The merged line takes the document memo as its description. Consequence: a bill with three items clearing the same GR/IR account posts ONE line; item-level detail lives in the document's own line items, `goods_receipt_lines` and links, not in the ledger.

### Document numbers
Per org and per type a series in `document_sequences` (prefix, padding, next number) is consumed atomically. The standard prefixes include JE- (manual journal, and also system entries such as Closing and Reversal), INV-, SR-, RCP- (customer payment), CN-, RFD-, EST-, PO-, BILL-, EXP-, PMT- (bill payment), VC-, DEP-, TFR-, OB- (opening), SO-, GRN-, ADJ-. If the user types a number, it is used verbatim and the series jumps past it. **Document numbers are not unique** (only `entryNumber` and `txnNo` are), so two documents can carry the same number. (lib/accounting/numbering.ts)

## Rules the system enforces
- Every entry balances to the cent; every line has exactly one of debit/credit, both rounded to 2 decimals; negative amounts are refused (use the other column). (lib/ledger.ts)
- Every account on a line must belong to the org, be Active, and not be a header account. (lib/ledger.ts)
- **Period lock**: no entry may be posted dated on or before `organisations.bookCloseDate`, except the system `Closing` entry. The same lock blocks editing a document (old date or new date on/before the lock) and deleting one. (lib/ledger.ts, lib/accounting/documents.ts)
- **Hand-entered sources** (`Manual`, `Opening`, `Deposit`, `Transfer`) may not post to an inventory control account (accounts mapped to roles RM_INVENTORY, WIP_STOCK, WIP_OPEN_ORDERS, FG_INVENTORY) nor to an account of subtype `PayrollClearing`. Entries with `externalSource` set are exempt. (lib/ledger.ts `assertNoControlAccounts`)
- On sales/purchase documents, an ACCOUNT line (no stocked item behind it) may not post to an inventory control account either; stock enters the books only through an item. (lib/accounting/documents.ts)
- The manual journal API requires every Accounts Receivable line to name a Customer and every Accounts Payable line to name a Vendor, and requires a reason code. This check is in the route, not in the engine. (app/api/ledger/journal/route.ts)
- **One creation path per document type, and it posts.** Invoice and Bill create through `postDocument`; the Receivables/Payables rows are mirrors written by `bridgeNativeInvoice` / `bridgeNativeBill`. The legacy invoice POST was deleted; `/api/invoices` is read-only. (lib/accounting/documents.ts)
- **An Invoice requires a customer picked from the list** (`partyId`); a typed name is not enough, because the receivable could not be collected or aged. (lib/accounting/documents.ts)
- **Bridge failures are loud**: if the ledger entry posted but the mirror into `invoices`/`ap_bills` fails, the call returns an error saying the entry was NOT rolled back. Do not retry by creating a second document; re-open and save, or run the reconciliation. (lib/accounting/documents.ts)
- **Derived state has one writer**: `invoices.paid` / `paymentStatus` / `paidAt` and `ap_bills.amountPaid` / `balance` are caches written only by `syncNativeInvoicePaid` / `syncNativeBillPaid` from the links graph. `paidAt` is the date of the latest settling document, never "today". Fully paid moves the collections stage to `Closed`; removing the settlement reopens it to `New`. (lib/accounting/documents.ts)
- **Edit and delete are gated on settlement, not on any link.** A document can be edited or deleted unless a `payment` or `credit` link points at it, or (for a credit-type document) its own unapplied amount has been applied elsewhere. Provenance links (PO, receipt, estimate, shipment) do not block. (lib/accounting/documents.ts `hasSettlementLink`, `deleteDocument`)
- Only these types can be edited in place: Invoice, SalesReceipt, CreditNote, RefundReceipt, Bill, Expense, VendorCredit, Payment, BillPayment. Deposit, Transfer, Manual journals and Opening cannot be edited; delete and re-enter. A `Reversed` entry cannot be edited or deleted. System entries (`Reversal`, `Closing`, `Depreciation`) cannot be deleted. (lib/accounting/documents.ts)
- **Delete is a hard delete** (lines, links, mirror rows and the header are removed; stock movements are unwound). It is refused if the stock the document created has been consumed downstream. Only `company_admin` and `super_admin` may call the delete route. The only record afterwards is the audit event `document_deleted`. (app/api/ledger/journal/[id]/route.ts, lib/accounting/documents.ts)
- Deleting a Bill gives back what it advanced: goods-receipt billed quantities and amounts, purchase-order billed progress, estimate/PO "invoiced" amounts through `tradeLineId`, and shipment invoiced quantities. Without this a receipt would stay "billed" forever. (lib/accounting/documents.ts `deleteDocument`)
- `reverseJournalEntry` still exists but is used only internally, to reopen a closed period (it reverses the Closing entry). It flips the original to `Reversed`, posts a `Reversal` entry with debits and credits swapped (names and FX preserved), refuses an already reversed entry or a reversal. (lib/ledger.ts, lib/accounting/period-close.ts)
- Reports count entries with status `Posted` and `Reversed` together, so an original and its reversal net to zero. (lib/accounting/financials.ts)
- Open-item rules: only entries of type `Invoice` (receivables) or `Bill` (payables) are open items that a payment can be allocated to. Manual journals posted to A/R or A/P are not open items and do not age. (lib/accounting/payments.ts, lib/accounting/analysis.ts)
- A document's number and entry fields (date, memo, reference) can be edited; its type, TXN number and entry number cannot. (lib/accounting/documents.ts)
- Native statements are only valid when the org is its own book of record: `requireLedgerAuthority` answers HTTP 409 for a synced org's summary statements. General Ledger is exempt. (lib/accounting/ledger-authority.ts, app/api/financials/route.ts)

### Mirrored versus native
`organisations.bookOfRecord` is `native`, `qbo` or `xero`. A synced org's invoices, bills and payments live in the provider and are mirrored into `invoices`, `payments`, `ap_bills`; their settlement is in `payment_applications`, not `transaction_links`. Ingestion of provider transactions into our GL (`lib/accounting/qbo-ingest.ts`) is called only from the CLI script, so a synced org's native ledger is incomplete: never answer a financial-statement question for such an org from `journal_lines`. A second, different test, `isSyncedOrg`, looks at whether any chart account has `source <> 'native'`; the two can disagree for an org that holds a token but keeps its books here. (lib/accounting/ledger-authority.ts, lib/accounting/account-roles-server.ts)

### System accounts
`ensureSystemAccounts` creates, when missing, Accounts Receivable (1100), Accounts Payable (2000), Undeposited Funds (1150), Sales Tax Payable (2200), Opening Balance Equity (3000), Retained Earnings (3900), Uncategorised Income (4999), Uncategorised Expense (6999), Exchange Gain or Loss (6950). Suspense (1999) and Payroll Clearing (2160) are created on demand. Inventory accounts are NOT system accounts: they are chosen by the user through posting groups. Control accounts are found by subtype (`AccountsReceivable`, `AccountsPayable`, `SalesTaxPayable`, `ExchangeGainOrLoss`, `RetainedEarnings`, `OpeningBalanceEquity`). (lib/accounting/system-accounts.ts, lib/accounting/documents.ts)

### Account taxonomy
Fifteen account types (QuickBooks vocabulary) decide where an account appears: Fixed Asset and Other Asset (non-current assets); Bank, Accounts Receivable, Other Current Asset (current assets); Equity; Long Term Liability (non-current liabilities); Accounts Payable, Credit Card, Other Current Liability (current liabilities); Income (Revenue); Cost of Goods Sold (Cost of Sales); Other Income; Expense (Operating Expenses); Other Expense (Finance Costs). The `type` string is authoritative; `classification` is only a fallback, and an unrecognised pair is logged and treated as a Current Asset. (lib/accounting/account-types.ts, lib/accounting/financials.ts `place`)

## What it reads and writes
`journal_entries`, `journal_lines`, `transaction_links`, `document_sequences`, `accounts` (chart; synced rows have `source` qbo/xero), `ap_dimensions` (classes, locations, cost centres), `organisations` (`bookCloseDate`, `currency`, `fiscalYearStartMonth`, `multicurrencyEnabled`, `bookOfRecord`), mirrors `invoices` and `ap_bills`/`ap_bill_lines`, `audit_events`, `bank_reconciliations`. See `docs/bible/generated/schema.md`.

## Screens and routes
- Screens: `/accounting/journal`, `/accounting/new/[type]` (the one form for all documents), `/accounting/transactions/[id]` (view/edit/delete one document, related transactions, attachments, audit history), `/settings/accounting/journal`, `/accounting/reconcile`, `/accounting/opening-balances`.
- `POST /api/documents/[type]` post a document; `GET/PUT /api/documents/[type]/[id]` payload for reopening / edit in place; `GET/POST /api/ledger/journal` list / post a manual journal; `GET/DELETE /api/ledger/journal/[id]` one entry with lines and links / delete; `GET /api/ledger/trial-balance`; `GET /api/financials` statements; `/api/accounting/[entity]` charts of accounts, items, tax rates, dimensions (see chapter 12).

## Ask the user when
- The org is synced to QuickBooks/Xero (check `bookOfRecord` / source of the chart): ask whether the record should be created in the provider or here. The posting API does not itself refuse a synced org.
- A document type is ambiguous (a supplier receipt: Bill to be paid later, or Expense already paid?). A bill is a liability; an expense is paid at once from a bank account.
- The date falls on or before the book close date: ask, do not change the date silently.
- Which account/class/location/project to use when the source document does not say. Never invent a posting account.
- Before any delete, edit of a posted document, or opening-balance replacement: state what will be removed and confirm.
- The party cannot be matched with certainty (two customers with similar names). An invoice needs a chosen customer record.

## Never do / the system refuses
- Never post an entry that does not balance, to an inactive or header account, or into a closed period. The engine refuses; do not work around it by changing the date without asking.
- Never post to an inventory control account or Payroll Clearing by hand; use a receipt, shipment, stock adjustment or timesheet posting.
- Never hand-edit billing state or the paid caches; settle through a Payment or BillPayment document.
- Never delete a document that has payments or credits applied; the user must remove those first.
- Do not create an invoice or bill through any path other than the document engine.
- AI connections cannot send email or change settings through these routes; see the sensitive-route policy in the MCP/PAX chapters.

## Known gaps, not built
- Reconciled bank lines are NOT protected: `updateDocument` and `deleteDocument` never check `journal_lines.reconciliationId`, so editing or deleting a document can silently alter a reconciled line. (grep of lib/accounting/documents.ts)
- Document numbers are not unique and there is no duplicate-supplier-bill-number check in native posting (only the EDI bill path checks).
- Stock movements created at post time (`commitDocumentInventory`) log and swallow errors, so a failed lot write after the entry posted leaves the ledger and stock out of step; the reconciliation `inventory_vs_gl` is what catches it. (lib/accounting/documents.ts)
- Nightly health: `ledger-health-check` runs the reconciliation checks (entries balance, A/R and A/P control agree with open invoices/bills, nothing posted-but-unbridged, nothing off-ledger, paid cache agrees with links, every A/R/A/P line has a party, lot placements, stock vs GL) for every org. (inngest/functions/ledger-health.ts, lib/accounting/reconcile.ts)
- Provider ledger ingestion is not wired into sync; synced orgs have no complete native GL.
- Per-user approval of ledger postings: only inventory/PO approval staging exists elsewhere; documents post immediately.

## Discrepancies
- CLAUDE.md (and the header of `lib/ledger.ts`) say entries are immutable and corrected only by reversal. In the code, documents are **edited in place** (lines deleted and re-inserted on the same entry) and **hard-deleted**; the Reverse endpoint was removed (2026-10-25). Reversal remains only for reopening a period. The code's answer governs.
- CLAUDE.md says posted lines are "replaced, not reversed" only for mirrored entries; for native entries the in-place edit also replaces lines, with an `updatedAt`/`updatedBy` stamp and a `document_edited` audit event, but no before/after record.
- `setOpeningBalances` deletes the existing Opening entry BEFORE posting the new one; if the new date is inside a closed period the post is refused after the old entry is already gone. Treat opening balances as admin-only and confirm first. (lib/accounting/opening-balances.ts)
