---
id: pay-a-supplier-bill
title: Pay a supplier bill (BillPayment), including partial payment and credits
triggers: ["pay <supplier>", "we paid bill BILL-0012", "record payment to supplier", "bank transfer to supplier for these invoices", "apply the credit note when paying", "partial payment to supplier"]
chapters: [11-documents-and-posting, 12-tax-currency-and-periods, 30-purchasing-and-payables, 32-parties-and-master-data, 72-ai-console-and-mcp]
---
# Pay a supplier bill (BillPayment)

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** Money documents are never applied by the agent; the person reviews and applies. (chapter 72; payments are absent from `PROPOSABLE`, lib/pax/policy.ts)

## Goal
Record that money left a bank account to settle named supplier bills (fully or in part), optionally using unapplied supplier credits, so the bills' open balances are right.

## What the user gives us
- Required: supplier, the date paid, the amount, the bank/cash/card account it left from, and which bills it settles (or "on account").
- Optional: payment method (Cash, Card, Cheque, Transfer...), bank reference, foreign currency and rate, a remittance advice or bank-statement line as a file.
- This playbook records a payment that HAS happened. It never moves money; there is no bank connection and payment runs do not post. (known-issues #16, chapter 30 section 10)

## Steps
1. Supplier: today `GET /api/payables/suppliers?search=`; verify `GET /api/parties/suppliers/[id]`.
2. Open bills for that supplier: today `GET /api/transactions/open?side=vendor&partyId=<supplierId>` -> `[{ id, docNumber, date, dueDate, total, open, origCurrency, origRate, openFx, totalFx }]`. `id` is the bill's **journal entry id**, and that is what `allocations[].targetId` needs; it is NOT the `ap_bills.id` returned by `GET /api/payables/bills`. Only native, Posted bills appear; bills synced from QuickBooks/Xero do not. (lib/accounting/payments.ts `openDocsForParty`, app/api/transactions/open/route.ts)
3. Unapplied credits: today `GET /api/transactions/credits?side=vendor&partyId=` -> supplier credits and earlier unapplied bill payments with `open` remaining. (lib/accounting/payments.ts `availableCreditsForParty`)
4. Bank account: `GET /api/accounting/accounts`, pick accounts of type Bank (or the card/cash account the user names). Never guess which account; ask if more than one. (app/api/accounting/[entity]/route.ts)
5. Work out allocations: each `{ targetId: <bill entry id>, amount }` with amount at most that bill's `openFx` (open balance in the bill's own currency). Partial payment = allocate less than `open`. Several bills = several rows. Match using the rules below.
6. Credits: `creditApplications: [{ sourceId, amount }]`; total credits may not exceed total allocated; cash needed = allocated - credits.
7. Currency: if a bill is in a foreign currency the payment must be entered in that currency (and cannot be combined with credit applications). The payment's own `exchangeRate` is required; the realized gain/loss posts automatically. (lib/accounting/documents.ts `settlePayment`)
8. Period lock: `GET /api/period-close`; payment date must be after the lock.
9. Draft for `POST /api/documents/BillPayment`: `{ date, partyType:"Vendor", partyId, amount, bankAccountId, paymentMethod?, reference?, memo?, allocations:[...], creditApplications:[...], currency?, exchangeRate? }`. Show it; needs new tool: `propose_document` (not proposable today).
10. After the click, report the `docNumber` (PMT-) and the new open balances, re-read with step 2.

## Matching rules
- A payment line matches a bill when the user or the remittance names the bill's supplier number (compare with `ap_bills.reference`, needs new tool: `find_supplier_bill_duplicates` to look up by reference) or our `BILL-` number, or when the amounts add exactly to chosen open bills.
- A single payment amount that equals one bill's open balance exactly = full payment of that bill; equal to a sum of open bills = propose that set, but ask if more than one set works.
- Amount below the sum of the chosen bills: do NOT reduce the allocation silently; ask which bill is part paid. The system refuses "Amount received is less than the amount being settled after credits." (lib/accounting/documents.ts)
- Amount above the allocations: the surplus becomes an unapplied supplier payment (on account); never invent an allocation to absorb it.
- Early-payment discount terms on the supplier are recorded but never applied by posting (chapter 32 gaps); a discounted payment is a smaller payment plus ask the user how to book the difference (a vendor credit with reason `discount`, then apply it).

## Ask the user when
- Which bank account: options = Bank accounts with current names.
- Which bills: "This payment of <amount> could settle <set A> or <set B>. Which?" Options: each set with bill numbers, dates and totals; "Something else".
- Short payment: "You paid <p>, the bill is <t>. Part payment, or is a discount/credit involved?" Options: "Part payment, leaves <rest> open", "Apply credit <C> as well", "Record the difference as a supplier discount credit first".
- Overpayment: "Leave <x> as unapplied credit on <supplier>?" Options: "Yes", "Apply to another open bill".
- Currency or rate not given for a foreign bill.
- The same payment may already be recorded: ask if a payment of that amount on that date to that supplier exists (check `GET /api/payables/suppliers/[id]/transactions`).
- Payment date missing, in a closed period, or earlier than the bill date.
- Bills that are not native (synced): "This bill lives in QuickBooks/Xero; record the payment there."

## Checks before drafting
1. Every `targetId` is in the open list and the party's; amounts do not exceed `openFx`. 2. Currency of the payment equals each bill's currency. 3. Credits <= allocated; cash >= allocated - credits. 4. Bank account is active, not a header. 5. Date after lock. 6. Duplicate payment (same supplier, amount, date). 7. Bill is not already fully paid (`accountingStatus` Paid) or on hold in an approval workflow: `GET /api/payables/bills?supplierId=` shows `workflowStatus` (Pending Review, On Hold...). Native bills post immediately without approval (chapter 11 gaps), so a hold is a business signal; tell the user. 8. Reconciled-line protection does not exist (known-issues #8).

## The draft the person reviews
Beside the remittance or bank line: supplier, date, bank account, method, reference, a table of bills (number, supplier ref, due date, open before, applied now, open after), credits used, any unapplied remainder, FX note, and the journal (Cr bank, Dr A/P, Dr/Cr exchange gain or loss). Highlight: part payments, overdue vs not yet due, unapplied surplus, foreign currency.

## What posting does
Cr bank for the amount; Dr Accounts Payable for the allocated amounts at each bill's original rate (plus any unallocated cash). Creates `payment` links (and `credit` links) to each bill, updates `ap_bills.amountPaid`, `balance` and `accountingPaymentStatus` (Unpaid / Partially Paid / Paid). A bill with a payment applied can no longer be edited or deleted until the payment is removed. (chapter 11 "Bill payment", lib/accounting/documents.ts `syncNativeBillPaid`)

## Refusals and what to tell the user
- "Cannot apply more than the open balance (x) of a document." -> reduce the allocation.
- "An applied document was not found or is already settled." -> it is paid, not native, or belongs to another supplier.
- "This bill was raised in <CCY> — settle it with a payment entered in <CCY>."
- "Applying an existing credit alongside a foreign-currency settlement isn't supported yet — settle this one by cash only."
- "Credits applied exceed the amount being settled." / "Amount received is less than the amount being settled after credits." / "Enter an amount received."
- "Select the account it was paid from." / "Pick the party from the list to apply to specific documents."
- Closed books message. (lib/accounting/documents.ts, lib/ledger.ts)

## Not possible today
- Console cannot create `BillPayment` documents (not proposable); no tool to propose one.
- Payment runs (`/payables/payment-runs`) are a tracking workflow only; never tell a user a run has paid anything. (known-issues #16)
- No bank-feed matching and no automatic discount application; no payment lookup by supplier reference.
- Credit-only settlement (amount 0 plus `creditApplications`) posts no journal entry and returns `id: null`; the agent must say so and verify via step 2. (lib/accounting/documents.ts lines 910-911, 1015)
