# Known issues found while writing the bible

Found 2026-12-15 while the chapters were written from the code. These are **behaviours of the system an agent must account for** and a **fix list for the owner**. Nothing here has been changed.

- **V** = verified by reading the code at the place named.
- **R** = reported by the chapter author from the code, not yet re-checked.

An agent must treat every item as a limit on what it may promise a user. For example: it must not promise that a bill cannot be a duplicate (V5), or that a restricted role cannot change shared records (V2).

## Could produce wrong books or lose data

| # | Issue | Where | Status |
|---|---|---|---|
| 3 | A stocked Bill or Expense can post **with no lot**: lot-creation errors are caught and only logged, so the ledger holds stock value the lots do not. The goods-receipt path was fixed for this in November; this path was not. | `lib/accounting/documents.ts` (the `.catch(console.error)` on the receipt and issue commits) | V |
| 4 | **Opening balances** delete the existing Opening entry before the replacement is posted. A failed post leaves no opening entry at all. | `lib/accounting/opening-balances.ts` (`setOpeningBalances`) | V |
| 5 | A native bill **does not refuse a repeated supplier reference**. It is stored, never checked. Only the EDI invoice path checks by supplier and reference. Uploaded bills will need their own duplicate check. | `lib/accounting/documents.ts` | V |
| 7 | A document that mixes tax **codes** and legacy flat tax **rates** would build an unbalanced entry (the control line carries all tax, the tax lines only the components). The ledger's balance check should refuse it with an unhelpful message. | `lib/accounting/documents.ts` (`pushTax`) | V by reading, not run |
| 8 | Edit and delete **do not check whether a line was bank-reconciled**, so reconciled lines are unprotected. | `lib/accounting/documents.ts` | R |
| 9 | Receiving has **no server cap on over-receipt** and no price check against the PO; those are screen warnings only. | `lib/inventory/receiving.ts` | R |

Access and permission issues (numbers 1, 2, 10, 11, 12 and part of 8) are kept in `known-issues-security.md`, which is for the owner only and is not given to the agents.

## Behaviour that differs from what the old notes say

| # | Reality | Where | Status |
|---|---|---|---|
| 6 | The ledger is **not immutable**: documents are edited in place and hard-deleted (admin only, gated on settlement and the book-close date). The Reverse route is gone. | `lib/accounting/documents.ts` (`deleteDocument`) | V |
| 13 | There is **no "standing sales order" status**. A sales order stays `Open`; progress is in line counters (shipped in `receivedQty`, invoiced in `billedQty`). | `lib/accounting/trade-documents.ts` | R |
| 14 | Only QuickBooks soft-deletes invoices. Xero's delete sets Closed and Paid; Sage has no deletion handling. | `lib/xero-sync.ts`, `lib/sage-sync.ts` | R |
| 15 | The daily chase pauses only Disputed, On Hold, Promised and automations-paused; **Escalated and Retention are still chased**. Staff promise routes do not supersede earlier Active promises. | `inngest/functions/chase.ts` | R |
| 16 | Payment runs are a **tracking workflow only**: nothing posts a payment. Parties have no name-duplicate guard, only a customer-code guard. | `lib/payables/`, `app/api/parties/` | R |
| 17 | Scan-to-receive and lot labels do not exist; `parseGs1` and `buildGs1` have no callers outside their own file. | `lib/gs1.ts` | R |
| 18 | Sync schedules in code comments ("every 30 minutes") are wrong; QuickBooks, Xero and Sage run daily, and QuickBooks and Xero are scheduled twice (`vercel.json` and Inngest). | `vercel.json`, `inngest/` | R |

## Found by the playbook authors (customer side and supplier side)

| # | Issue | Where | Status |
|---|---|---|---|
| 20 | A plain Invoice of stocked goods that **already shipped issues the stock and books cost of sales a second time**. Invoicing shipped goods must go through invoice-from-shipments. There is no customer On Hold or credit-limit check at posting. | `lib/accounting/documents.ts`, `lib/inventory/shipping.ts` | R |
| 21 | A **credit-only application (amount 0) posts no entry** and skips the paid-status sync, so the Collections Board may keep showing the invoice open. | `lib/accounting/documents.ts` | R, read not run |
| 22 | **Invoice-from-shipments** bills the shipment's `sale_rate` (never the sales order's rate), cannot bill part of a shipment, drops the order's project, has no price override, and has no duplicate invoice-number check. | `lib/inventory/shipping.ts` | R |
| 23 | A proposed `POST /api/communications` with channel Email, direction Outbound **records an email that was never sent** and advances the invoice stage. | `app/api/communications`, `lib/pax/policy.ts` | R |
| 24 | The sales-order list reports `invoicedNet`, `remainingNet` and `pct` from `invoiced_amount`, which sales-order invoicing never advances, so they read as nothing invoiced. Use the line counters. | `app/api/trade-documents/[kind]/route.ts` | R |
| 25 | **Creating a bill from receipts bills whole receipts** (the whole remaining quantity of every line chosen); a part-quantity invoice needs an edit afterwards, and a line cannot be dropped that way. `GET /api/payables/bills?search=` matches only the internal `BILL-` number, not the supplier reference. | `lib/inventory/receiving.ts`, `app/api/payables/bills/route.ts` | V (search), R |

## What is not built that the AI plan needs

The PAX console has no file upload, no document reading, no matching, no bill or invoice creation and no way to ask a structured question. See chapter 72.
