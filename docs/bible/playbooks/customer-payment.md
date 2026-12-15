---
id: customer-payment
title: Record a customer payment and apply it to invoices
triggers: [customer paid, record a payment, payment received, apply this payment, remittance advice, bank deposit, customer sent a cheque, part payment, unapplied payment, on account]
chapters: [documents-and-posting, receivables-and-collections, tax-currency-and-periods, parties-and-master-data, ai-console-and-mcp]
---
# Customer payment

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** Recording a payment is deliberately absent from the console's allowlist because it moves money records (lib/pax/policy.ts header comment, chapter 72). The agent prepares; a person applies. Steps marked "needs new tool" do not exist yet.

## Goal
Record one customer payment against the right bank account and apply it to the right open invoices, with any remainder held as an unapplied credit, and show what the Collections Board will then say.

## What the user gives us
Remittance advice, bank statement line, cheque photo, or text. Fields:
- **Required:** customer; amount received; date received (`YYYY-MM-DD`); bank (deposit-to) account.
- **Needed to apply:** which invoices and how much to each (remittance lists invoice numbers).
- **Optional:** payment method (Cash, Card, Cheque...), reference (cheque or transfer number), memo.
- Handwriting/photos: amounts, cheque number and invoice numbers are the unclear ones; read them back. Never infer an invoice number.

## Steps
1. **Find the customer** (chapter 32). today: `GET /api/parties/customers`, `GET /api/search?q=`.
2. **Read what is open.** today: `GET /api/transactions/open?side=customer&partyId=<id>` returns native open invoices as `{ id, docNumber, date, dueDate, total, open, origCurrency, origRate, openFx }`; `id` is the invoice's JOURNAL ENTRY id, which is what allocations take (it is not `invoices.id`) (app/api/transactions/open/route.ts, lib/accounting/payments.ts). Also `GET /api/transactions/credits?side=customer&partyId=` for unapplied payments and credit notes.
3. **Invoice type check.** An invoice with a provider id (QuickBooks, Xero, Sage) is managed in that system. A payment on it must be entered there; `POST /api/invoices/{id}/payment` answers 409 "managed in QuickBooks..." (app/api/invoices/[id]/payment/route.ts, chapter 20). Native invoices only appear in step 2's list.
4. **Bank account.** today: `GET /api/accounting/accounts` (chart; choose type Bank). Ask if the user did not say; "Undeposited Funds" exists as a system account the collections quick-action uses (app/api/invoices/[id]/payment/route.ts).
5. **Match the money to invoices** (rules below), then ask.
6. **Draft.** needs new tool: `draft_document` with type `Payment`. Posts nothing.
7. **Apply** (the click): `POST /api/documents/Payment` body `{ date, partyType:"Customer", partyId, partyLabel?, bankAccountId, amount, paymentMethod?, reference?, memo?, currency?, exchangeRate?, allocations:[{ targetId:<entry id>, amount }] }` (lib/accounting/documents.ts `settlePayment`). The collections quick path for a single invoice is `POST /api/invoices/{id}/payment { amount, paidDate }` (required), which posts the same Payment against Undeposited Funds.
8. **Optional bank deposit.** Payments post Dr bank directly; a Deposit bundles them only for traceability: `POST /api/documents/Deposit { date, bankAccountId, lines, sweptPaymentIds }`; candidates from `GET /api/documents/payments/available-for-deposit`. Do not add a source line for cash already received (chapter 11). Not proposable today.

## Matching rules
- **Exact:** the remittance's invoice numbers match open invoice `docNumber`s for THIS customer; amounts per invoice stated. Apply as stated.
- **Near:** an amount equal to one open invoice or the sum of a subset: propose it as a candidate and ask; never apply by guess. Oldest-first is a suggestion only when the user says "apply to the oldest".
- Number appears on two customers' invoices (`invoice_number` is not unique): use the customer and amount to decide and ask if ambiguous (chapter 20).
- Allocation cannot exceed an invoice's open balance (refused) and the open balance is in the invoice's own currency (`openFx`) (lib/accounting/documents.ts).
- **Partial payment:** amount to that invoice below its open: fine; invoice becomes Partially Paid.
- **Overpayment:** cash beyond allocations is posted to A/R as an unapplied payment, usable later via `creditApplications` (chapter 11). Ask before leaving a remainder on account.
- **Cash must cover allocations after credits:** "Amount received is less than the amount being settled after credits." Tolerance: half a cent.
- Existing credits for the same customer: offer them (`creditApplications:[{ sourceId, amount }]`); not combinable with a foreign settlement.

## Ask the user when
1. Which customer (several or none). 2. Which bank account. 3. Which invoices and how much each, when the remittance is missing or the amount matches several combinations: "Apply 1,200.00 to INV-1007 (open 1,200.00), or split INV-1004 800 + INV-1009 400?" 4. Remainder: leave on account, or apply to another invoice? 5. Date unclear or in a closed period. 6. Currency: payment in a currency other than the invoice's is refused; ask which. 7. The invoice is synced from QuickBooks/Xero/Sage: "Record it there; shall I add a note to the collections timeline instead?" (note via `POST /api/communications`, see record-promise-or-dispute). 8. A deduction (bank fee, withholding tax) makes the cash lower than the invoice: no short-pay write-off exists; ask what to do (the system will refuse the shortfall unless the allocation is lowered).

## Checks before drafting
Period lock (`GET /api/period-close`); open balance per invoice (step 2); invoice currency equals the payment currency (else refused); duplicate payment (same customer, amount, date, reference: `GET /api/customers/{id}/transactions`, type Payment; needs new tool `find_payments`; the only duplicate guard today is the open balance); the customer's locked currency; multi-currency enabled for foreign; bank account is a Bank type account; reconciliation: edits and deletes do not check whether the bank line was reconciled (known-issues #8).

## The draft the person reviews
Remittance image beside: customer, date, bank account, method, reference, amount; a table of each invoice (number, due date, open before, applied, open after, new status); credits applied; unapplied remainder; FX note if foreign. Highlight: amount that matches no invoice combination, remainder on account, invoice being paid late, closed period, a synced invoice that cannot be paid here.

## What posting does
- Dr bank (amount); Cr Accounts Receivable for allocations (each at its invoice's own original rate) plus unallocated cash; Dr/Cr Exchange Gain or Loss when foreign (lib/accounting/documents.ts `settlePayment`).
- Creates a `payment` link per invoice (and `credit` links when credits are used); then `syncNativeInvoicePaid` recomputes the invoice row: `paid` = sum of links capped at total, status Unpaid / Partially Paid / Paid, `paid_at` = date of the latest settling document, stage `Closed` when fully paid (a stage a person chose is not overwritten otherwise; if a settlement is later removed `Closed` returns to `New`) (lib/accounting/documents.ts `syncNativeInvoicePaid`).
- Board: a fully paid invoice leaves the open list (Closed); a part-paid one stays with a lower open balance; an open promise on it is marked `Met` by the next 08:00 UTC sweep when the invoice is Paid (chapter 20).
- Numbered RCP-, editable until its unapplied credit is used elsewhere; delete is admin only (chapter 11).

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "Select the account to deposit to." | Need the bank account. |
| "Enter an amount received." | Amount is zero with no credit applied. |
| "Pick the party from the list to apply to specific documents." | Choose the customer record. |
| "An applied document was not found or is already settled." | The invoice is not open for this customer (already paid, or a synced invoice). |
| "Cannot apply more than the open balance (X) of a document." | Lower the allocation. |
| "This invoice was raised in USD - settle it with a payment entered in USD." | Currency must match. |
| "Amount received is less than the amount being settled after credits." | Cash does not cover the allocations. |
| "Credits applied exceed the amount being settled." | Credits too large for the allocated invoices. |
| "This invoice is managed in QuickBooks - record the payment there..." (409) | Cannot post here. |
| "The books are closed through ..." | Date locked. |

## Not possible today
No draft or file tools; Payment is not proposable; no short-pay or bank-fee handling; no duplicate-payment guard; no reconciliation awareness; credit-only application leaves `invoices.paid` stale (see record in customer-credit-note); payment runs are a tracking workflow only for suppliers (known-issues #16).
