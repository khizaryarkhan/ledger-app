---
id: documents-and-posting
title: Documents and posting — what each document type needs and what it posts
modules: [accounting, receivables, payables, manufacturing]
code: [lib/accounting/documents.ts, lib/accounting/trade-documents.ts, lib/accounting/entry-reasons.ts, lib/accounting/payments.ts, lib/accounting/numbering.ts, lib/accounting/document-print.ts, lib/accounting/recurring.ts, app/api/documents, app/api/ledger/journal, app/api/recurring-templates]
---
# Documents and posting

## What this is
A "document" is a business paper an accountant enters: invoice, bill, payment, journal... Each type has one posting recipe that turns it into balanced debit/credit lines (chapter 10 explains the ledger underneath). Three further types (Estimate, Purchase Order, Sales Order) are **trade documents**: they commit nothing to the ledger until converted or fulfilled. An agent that creates documents must supply the right input shape (`PostDocInput` for ledger documents) and must expect clear refusals when something is missing.

## Vocabulary
- **Party**: `partyType` `"Customer"` or `"Vendor"` plus `partyId` (a record id) and/or `partyLabel` (typed name).
- **Line** (`DocLineInput`): `itemId`, `accountId`, `description`, `qty`, `rate`, `amount` (net before tax, or gross when `pricing` is `"inclusive"`), `taxRateId` or `taxCodeId`, `classId`, `locationId`, `projectId`. `amount` is the truth; qty and rate are informational except where stock moves.
- **Control dimension**: `controlClassId` / `controlLocationId` classify the A/R, A/P or bank line; per-line `classId`/`locationId` classify the item lines. Header `projectId` goes on item lines only.
- **Allocation**: `allocations: [{ targetId, amount }]` applies a payment to invoices/bills (targetId is the invoice's or bill's journal entry id). **Credit application**: `creditApplications: [{ sourceId, amount }]` draws an unapplied payment or credit.
- **Reason code**: a fixed code explaining a credit or a manual journal (lists below).

## How it works
`POST /api/documents/[type]` accepts a body shaped like `PostDocInput` (the URL gives `type`), calls `postDocument(orgId, input, actorId, { requireReason: true })` and returns the entry (`id`, `docNumber`, `txnNo`). Allowed `[type]`: Invoice, SalesReceipt, CreditNote, RefundReceipt, Bill, Expense, VendorCredit, Payment, BillPayment, Deposit, Transfer. A manual journal uses `POST /api/ledger/journal` instead; Estimate/PO/SO use `/api/trade-documents/[kind]`. Order of work inside `postDocument`: date format; default terms from the party; validate reason and received date; currency checks; per-type line build; inventory plan (stock lots, cost of sales); post entry; commit stock; create links; mirror to Receivables/Payables; close linked PO lines; audit event.

Common checks on every ledger document: date `YYYY-MM-DD`; party currency must equal the document currency when the party already has one; a foreign currency needs multi-currency enabled and a rate above zero (chapter 12); period lock; accounts active and not header.

### Item-driven posting (sales documents)
For Invoice, SalesReceipt, CreditNote and RefundReceipt **every line must name an item** (zero-amount lines are dropped). The account is derived from the item (its income account, or `SALES_RETURNS` for a returned stocked item), never from the request; the line's `accountId` and `accountOverride` are ignored. An item with no income account is refused by name. Invoice and SalesReceipt also refuse an item switched off for sale ("Can be sold" off); credits and returns are exempt. Estimate also requires an item on every line. Bills, expenses and vendor credits accept either item lines or account lines.

### Stock effects (items of a tracked kind with `qty`)
- Invoice / SalesReceipt: also posts Dr cost of goods sold, Cr inventory at the FIFO lot cost (home currency) and issues the lots. A line flagged `costedAtShipment` skips this (used by invoice-from-shipment). Selling more than is available is refused; unlocated stock is drawn and flagged.
- Bill / Expense: the debit goes to the item's inventory account (not overridable) and a receipt lot is created at the line cost. Quantities are converted to base units (`unitsPerOrderUnit`).
- CreditNote / RefundReceipt with `goodsReturned: true`: stock goes back into the lots it was sold from at current lot cost, reversing cost of sales. Without `goodsReturned` it is a price credit and no stock moves.
- VendorCredit with `goodsReturned: true`: stock leaves the lots that supplier supplied; any gap between the credit and lot cost goes to purchase price variance. Without it, a stocked line credits purchase price variance, not inventory.
(lib/accounting/documents.ts `planDocumentInventory`, `buildSalesPurchaseLines`)

## Document types

Notation: Dr = debit, Cr = credit; "net" = line amount before tax; "gross" = net + tax; all in transaction currency then converted to home (chapter 12).

### Invoice (`Invoice`, numbered INV-)
- **Minimum to create**: `date`; `partyType:"Customer"`; `partyId` (a real customer record; a typed name is refused); `lines` with `itemId` and `amount` on each line. Strongly advisable: `termsDays` or `dueDate`, `reference` (customer PO number), `qty` and `rate`, a tax code or rate.
- **Posts**: Cr income account per item line (net); Cr tax; Dr Accounts Receivable for gross with the customer as Name. Stocked items add Dr cost of sales / Cr inventory.
- **Due date**: explicit `dueDate`, else `date + termsDays`, else the customer's own payment terms, else none (the Receivables mirror then uses the invoice date). Only Invoice and Bill carry a due date.
- **Side effects**: a row appears in `invoices` (Receivables, collections board, ageing) linked by `journalEntryId`, status Unpaid. `projectId` on the header is carried to the lines and the mirror.
- **Edit/delete**: both allowed until a payment or credit is applied. Deleting also removes the `invoices` row and un-invoices shipments or estimate lines it came from.
- Reason code: not used.

### Sales receipt (`SalesReceipt`, SR-)
- **Minimum**: `date`; item lines with `amount`; `bankAccountId` (deposit-to account). Party optional.
- **Posts**: Cr income (net), Cr tax, Dr the bank/deposit account for gross. No receivable is created. Stock effects as for Invoice.
- Edit/delete: allowed (no settlement is possible).

### Credit note (`CreditNote`, CN-)
- **Minimum**: `date`; `partyType:"Customer"` and `partyId` (a label alone is accepted by the form check but returned goods require `partyId`); item lines; **`reasonCode`** from the credit list (the API route insists). Set `goodsReturned: true` only if goods came back.
- **Posts**: Dr income (or sales returns for a returned stocked item) per line, Dr tax; Cr Accounts Receivable for gross. A credit note is NOT automatically applied to an invoice: it becomes an unapplied customer credit, drawn down by a Payment with `creditApplications`.
- Not mirrored into the `invoices` table.

### Refund receipt (`RefundReceipt`, RFD-)
- **Minimum**: as credit note plus `bankAccountId` (paid-from account); reason code required.
- **Posts**: Dr income/returns, Dr tax; Cr bank for gross.

### Bill (`Bill`, BILL-)
- **Minimum**: `date`; `partyType:"Vendor"`; `partyId` (or at least `partyLabel`, but then it cannot be paid by allocation); lines with `amount` and either `itemId` or `accountId`. Strongly advisable: `reference` (the supplier's own bill number), `dueDate`/`termsDays`, `receivedDate`.
- **Posts**: Dr expense (or inventory asset for a stocked item) per line (a negative line posts as a credit: supplier discount); Dr input tax; Cr Accounts Payable for gross with the vendor as Name.
- **Sourcing check**: an item may only be bought from suppliers linked to it (or if the item is open to any supplier); otherwise the bill is refused naming the item. `VendorCredit` is exempt.
- **Side effects**: a row in `ap_bills` (+ `ap_bill_lines`) at workflow status `Pending Review`; lines carrying `poLineId` advance the purchase order's billed progress and link PO to bill.
- **Receiving goods first**: a PO line for a stocked item cannot be billed straight from the PO; goods are received (GRN, Dr inventory / Cr GR/IR clearing) and the bill is made from the receipt (Dr GR/IR / Cr A/P) through `billFromReceipts`. That path is covered in the inventory chapter.
- **Edit/delete**: allowed until a payment or credit is applied; delete un-bills receipts and PO lines it advanced.

### Expense (`Expense`, EXP-)
- **Minimum**: `date`; lines (item or account) with `amount`; `bankAccountId` (the account it was paid from). Party optional.
- **Posts**: Dr expense/inventory, Dr input tax; Cr bank for gross. Not mirrored into Payables.

### Supplier credit (`VendorCredit`, VC-)
- **Minimum**: `date`; `partyType:"Vendor"` and `partyId`; lines; `reasonCode` from the credit list; `goodsReturned` if goods went back.
- **Posts**: Dr Accounts Payable for gross; Cr expense/inventory/price variance per line, Cr input tax. Unapplied credit is drawn by a BillPayment with `creditApplications`.

### Customer payment (`Payment`, RCP-)
- **Minimum**: `date`; `partyType:"Customer"`, `partyId`; `amount` > 0; `bankAccountId`. To settle invoices: `allocations` listing each invoice's entry id and amount.
- **Posts**: Dr bank for the amount; Cr Accounts Receivable for allocated amounts (at each invoice's own original rate) plus any unallocated cash (an **unapplied payment**, usable later as a credit); Dr/Cr Exchange Gain or Loss for the difference when foreign.
- **Rules**: cannot apply more than a document's open balance; an applied document must be open and the party's; allocation currency must equal the document's own currency; credits may not exceed what is settled; cash must cover what is settled after credits; a foreign settlement cannot be combined with credit applications. `paymentMethod` is stored (Cash, Card, Cheque...).
- **Credits only**: `amount` 0 with `creditApplications` posts **no journal entry** (links only) and returns `id: null`.
- **Effects**: creates `payment` and `credit` links, updates `invoices.paid` and stage Closed when fully paid. Editing re-plans the settlement ignoring its own links; refused if its unapplied credit was used elsewhere or if the new amount is not above zero.

### Bill payment (`BillPayment`, PMT-)
Mirror of Payment: Cr bank; Dr Accounts Payable; links to bills; updates `ap_bills.amountPaid`, `balance`, `accountingPaymentStatus` (Unpaid / Partially Paid / Paid).

### Bank deposit (`Deposit`, DEP-)
- **Minimum**: `date`; `bankAccountId`; `lines` each with `accountId` and `amount` (what is being deposited, from income or other accounts).
- **Posts**: Cr each source account; Dr the bank for the total. `sweptPaymentIds` records native Payments bundled in the deposit as `deposit_sweep` links **for traceability only**; nothing in postings changes, because native Payments already debited the bank. Do not add a source line for the same cash again without asking.
- Cannot be edited; delete and re-enter. Only available payments not already swept are offered (`/api/documents/payments/available-for-deposit`).

### Transfer (`Transfer`, TFR-)
Minimum: `date`, `bankAccountId` (from), `toBankAccountId` (to), `amount` > 0, accounts different. Posts Dr destination, Cr source. Not editable.

### Manual journal (`Manual`, series JE-)
- Via `POST /api/ledger/journal`: `entryDate`, `lines` (2 to 100; each `accountId` plus `debit` or `credit`), **`reasonCode`** (required): accrual, prepayment, depreciation, provision, reclass, correction, payroll, fx_revaluation, write_off, other. Optional `memo`, `docNumber`, per-line class/location/cost centre/project/name.
- Lines to Accounts Receivable must name a Customer, to Accounts Payable a Vendor. A manual journal on A/R or A/P is not an open item and is not aged. Amounts are home currency.
- Not editable; delete (admin only) and re-enter. Cannot touch inventory control or payroll clearing accounts.

### Opening balances (`Opening`, OB-)
One entry per org: `POST /api/accounting/opening-balances { date, entries:[{accountId,debit,credit}] }` (admin). The net difference posts to Opening Balance Equity. Saving again replaces the entry. Stock accounts are refused here; opening stock goes through a stock count flagged as opening.

### Estimate / Purchase Order / Sales Order (trade documents)
Created through `POST /api/trade-documents/[kind]` (`Estimate`, `PurchaseOrder`, `SalesOrder`), numbered EST-, PO-, SO-. **No ledger impact at creation.**
- **Minimum**: `issueDate`; a party (`partyId` or `partyLabel`: customer for Estimate/SO, supplier for PO); `lines` with `amount` and an item or account; Estimate needs an **item on every line**. Optional: `expiryDate` (Estimate valid-until; PO/SO delivery date), `memo`, `currency`, `projectId` (Estimate/SO, must belong to the customer), PO `salesOrderId` and `shipToLocationId`, SO `customerShipToId` and `partyRef` (the customer's own PO number), `incoterm`.
- **Rules**: a Purchase Order applies the supplier-sourcing rule; a Sales Order refuses items not for sale; units must be known units/pack types; tax is the flat `taxRateId` rate only (no tax codes); terms and Incoterm are copied from the party at creation.
- **Status** `Open` -> `Partial` -> `Closed` as lines are invoiced/billed. Trade documents cannot be edited after creation. Delete is admin-only and refused once converted, partly or fully billed, or once receipts/shipments/bills exist.
- **Convert**: `convertTradeDoc` on an Estimate (full, a percentage, or per-line amounts) posts an **Invoice**, on a PO posts a **Bill** (only if no line is a stocked item). It dates the new document today (UTC date), links `progress_invoice` / `po_bill`, and advances each line's invoiced amount; repeatable until nothing remains. A Sales Order is never converted: it ships (Shipping) and is invoiced from the shipment.
- Trade documents are print/PDF/email/attachment capable (`docType` `trade`).

## Rules the system enforces
- **Reason is required when a person creates** a credit (CreditNote, RefundReceipt, VendorCredit) or a manual journal; allowed credit codes: price_adjustment, goods_returned, damaged, wrong_item, short_delivery, billing_error, discount, goodwill, other. System callers (recurring, receipt matching) are not forced; edits never force one. (lib/accounting/entry-reasons.ts, app/api/documents/[type]/route.ts)
- `receivedDate` (Bill, Expense, VendorCredit only) must be a valid date, not before the document date and not later than tomorrow UTC. (lib/accounting/entry-reasons.ts)
- A document with no due date and no terms takes the party's own payment terms (Invoice and Bill only). (lib/accounting/documents.ts)
- Payments only see open items of type Invoice (customers) or Bill (suppliers) for that party with status Posted. (lib/accounting/payments.ts)
- A payment whose cash is zero must carry a credit application, else "Enter an amount received". (lib/accounting/documents.ts)
- Editing a payment: its unapplied credit must not have been used elsewhere; the settlement is re-planned; affected invoices/bills are re-synced. (lib/accounting/documents.ts `updateDocument`)
- Bill/Expense item lines of a stocked kind always debit the item's inventory account. A stocked item cannot post to a hand-chosen account. (lib/accounting/documents.ts)
- A Bill that references purchase-order lines (`poLineId`) advances those lines; failing to do so returns an error saying the bill WAS posted. (lib/accounting/documents.ts)
- Edit in place applies to the seven line-item types and the two payment types; the stored form input (`sourcePayload`) is what reopens a document; older documents are reconstructed best-effort (items and qty are not recoverable). (lib/accounting/documents.ts `documentPayload`)
- Role: posting and editing documents has no role check beyond the org's module access and custom-role edit right; **delete is admin only**; opening balances, period close, fixed-asset and tax-setup writes are admin only. (app/api/documents, app/api/ledger/journal/[id]/route.ts)

## What it reads and writes
Writes `journal_entries`, `journal_lines`, `transaction_links`, `invoices` and `ap_bills`/`ap_bill_lines` (mirrors), stock tables (`inventory_lots`, `inventory_movements`, `lot_allocations`), `trade_documents`/`trade_document_lines`, `audit_events` (`document_created`, `document_edited`, `document_deleted`, `document_emailed`, `attachment_added`, `attachment_removed`), `document_attachments`, `recurring_templates`. Reads items (`ap_items`), parties, tax rates/codes, accounts.

## Attachments, email, print, recurring, audit
- **Attachments** (any ledger or trade document): uploaded straight from the browser to Blob storage; allowed types PDF, PNG, JPEG, WebP, HEIC, Word, Excel, CSV, text; max 25 MB; the stored URL is never returned, downloads go through `GET /api/documents/attachments/[id]` after an org check. Routes under `/api/documents/attachments`. (lib/document-attachments.ts)
- **Print and PDF**: `/api/print/document` and `/api/print/pdf` produce the printed form for line-item types, Payment/BillPayment (printed as a receipt/remittance listing what was applied), Deposit, Manual and Transfer (printed as a debit/credit voucher), and trade documents. (lib/accounting/document-print.ts)
- **Email**: `POST /api/email/send` with `attachDocument` renders and attaches the PDF. The document screen offers it for Invoice, SalesReceipt, CreditNote, RefundReceipt, Payment, BillPayment; purchase documents received from suppliers (Bill, Expense, VendorCredit) are deliberately not emailable. Sending is a sensitive action: never send without the user's explicit instruction.
- **Recurring**: only Invoice, SalesReceipt, CreditNote, RefundReceipt, Bill, Expense, VendorCredit can be made recurring, always from an existing saved document (`POST /api/recurring-templates` with `sourceEntryId`, `frequency` daily/weekly/monthly/yearly, `interval`, `startDate`, `endType` never/after/on, optional `autoSend`). A daily job (06:00 UTC) posts each due occurrence through `postDocument` with its own date and number; month-end dates clamp (31 Jan + 1 month = 28 Feb). Pause, resume, delete from `/accounting/recurring`. (lib/accounting/recurring.ts, inngest/functions/recurring.ts)
- **Audit history**: `GET /api/documents/audit?docType=ledger|trade&docId=` lists events; a deleted document's trail stays readable.

## Screens and routes
Screens: `/accounting/new/[type]`, `/accounting/transactions/[id]`, `/accounting/journal`, `/accounting/trade/[kind]` (estimates, purchase orders, sales orders), `/accounting/trade/sales-orders/[id]`, `/accounting/recurring`, `/accounting/approvals`. Routes: `POST /api/documents/[type]`, `GET|PUT /api/documents/[type]/[id]`, `DELETE /api/ledger/journal/[id]`, `POST /api/ledger/journal`, `GET|POST /api/trade-documents/[kind]`, `DELETE /api/trade-documents/[kind]/[id]`, `POST /api/trade-documents/[kind]/[id]/convert`, `/confirm`, `GET|POST /api/recurring-templates`.

## Ask the user when
- **Supplier paper: Bill or Expense?** If it will be paid later, Bill; if already paid, Expense with the paid-from account.
- **Handwritten or scanned invoice**: which customer/supplier record, which item or expense account per line, whether tax is included in the printed prices (`pricing: "inclusive"`), the currency, and the document date vs received date. Never guess an account for an expense line.
- **Matching a bill to purchase orders / receipts**: if the supplier has several open POs or the quantities differ from what was received, ask which to match. Stocked items must be received first; do not bill them straight from the PO.
- **A credit**: the reason code, whether goods were returned, and which invoice it is meant to offset (a credit note does not auto-apply).
- **A payment**: which invoices it settles and how much to each; whether any excess stays on account. Paying less than the sum of allocations is refused.
- **Number**: whether to keep the auto number or use the supplier/customer's own; numbers are not checked for duplicates.
- Any document dated in a closed period, in a foreign currency without a stated rate, or for a synced (QuickBooks/Xero) org.

## Never do / the system refuses
- Never create an invoice without a customer record, or a line without an item on sales documents.
- Never post goods as an expense when they are stocked items: receive them.
- Never apply a payment above the open balance or across currencies.
- Never email, delete, replace opening balances, or close a period without an explicit instruction.
- Never delete a document with payments/credits applied; never edit a Reversed or system entry.

## Known gaps, not built
- No duplicate check on supplier bill reference or document numbers in the native path.
- No approval step for native documents; they post immediately (staged approval exists only for some inventory postings).
- Trade documents cannot be reopened for edit; to change one, delete and re-create (admin) if nothing has progressed.
- A credit note cannot be applied to an invoice from the credit note form; apply it via a Payment document.
- Converted documents are dated today (UTC) not the original document date.
- Recurring cannot cover payments, deposits, transfers, journals or trade documents.

## Discrepancies
- CLAUDE.md said Bill and Expense posting accept account or item lines everywhere; in code sales types are **item-only** (Phase 2), purchases keep both.
- CLAUDE.md lists Estimate as emailable and Bill as not; the document screen's email set is Invoice, SalesReceipt, CreditNote, RefundReceipt, Payment, BillPayment (trade documents are emailed from their own screen).
- CreditNote form check accepts `partyLabel` alone, but a returned-goods credit and any later credit application need `partyId`.
- The mixing of `taxCodeId` lines and `taxRateId` lines on one document is described as supported in CLAUDE.md; in `pushTax` only the code components are posted when any exist, so a document mixing both would not balance (read from code, not run). Use one tax method per document.
