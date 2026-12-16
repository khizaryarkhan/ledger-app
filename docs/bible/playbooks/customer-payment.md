---
id: customer-payment
title: Record a customer payment and apply it to invoices
triggers: [customer paid, record a payment, payment received, apply this payment, remittance advice, customer sent a cheque, part payment, unapplied payment, on account]
chapters: [documents-and-posting, receivables-and-collections, tax-currency-and-periods, parties-and-master-data, ai-console-and-mcp]
---
# Customer payment

**Nothing changes until the person presses Apply.** `api_write` only proposes: the request is stored and shown as a card, and Apply runs it as that person, so their role and the posting checks decide whether it succeeds (lib/pax/tools.ts, lib/pax/policy.ts). After proposing, say "please review the card", never "done". A card expires after 30 minutes (`PROPOSAL_TTL_MS`, lib/pax/policy.ts).

**Talk in business words.** Name the customer, the invoice numbers (INV-1007), the bank account by its name and amounts with their currency. Never show ids, routes, field names or JSON Write dates as 15 Dec 2026 and amounts as 12,500.00 USD (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 tool calls per step (`MAX_WRITE_STEPS`, `MAX_CALLS_PER_STEP`, lib/pax/agent.ts). The routes below are the real ones (`CHANGE_RECIPES`, lib/pax/knowledge.ts): do not call `list_api_routes` to check them. Three steps is normal: look up, (ask once), propose.

## Where the books are
- **Books kept in the app** (the invoice has a ledger entry): follow the steps below.
- **Books in QuickBooks** (analyze returns the invoice with `entryId` null): a payment must be recorded in QuickBooks, never with `/api/documents/Payment` (it would not reach QuickBooks and would count twice) (lib/pax/prompt.ts, lib/pax/analysis.ts `ArRow.entryId`). If `qbo_api` can propose (admins, organisation allows it): read the invoice with `qbo_api` GET `query` `select Id, Balance, CustomerRef from Invoice where DocNumber = 'INV-1007'`, read the bank account with `select Id, Name from Account where AccountType = 'Bank'`, then propose `qbo_api` POST `payment` with `CustomerRef`, `TotalAmt`, `TxnDate`, `DepositToAccountRef`, `Line:[{ Amount, LinkedTxn:[{ TxnId, TxnType:"Invoice" }] }]` (docs/mcp-qbo-api.md "Apply a payment to an invoice", lib/pax/tools.ts `qboTool`). Otherwise tell the user to record it in QuickBooks; it syncs back.
- **Books in Xero or Sage**: there is no write path from the console; tell the user to record it there (lib/pax/prompt.ts).

## Steps (books in the app)
1. **Find the invoices and the bank account in one step** (two calls):
   - `analyze` `{ dataset:"receivables", filters:{ number:"INV-1007" }, withRows:true }`; with no invoice number use `filters:{ customer:"<name>" }`. Each row gives `txnNumber`, `customer`, `customerId`, `currency`, `openBalance`, `dueDate` and `entryId` (lib/pax/analysis.ts `ArRow`). `entryId` is what an allocation needs; `txnId` is NOT (it is the collections row id).
   - `api_get` `/api/accounting/accounts` with `fields:["id","name","type","currency","status"]`; keep rows of type `Bank` (app/api/accounting/[entity]/route.ts lists the whole chart, no filter).
2. **Only if the user mentioned a credit or an earlier unapplied payment:** `api_get` `/api/transactions/credits` with query `side=customer&partyId=<customerId>` (app/api/transactions/credits/route.ts).
3. **Ask once** (below) for whatever is still missing. Skip this step when nothing is.
4. **Propose:** `api_write` POST `/api/documents/Payment` with body
   `{ date, partyType:"Customer", partyId:<customerId>, amount, currency:<invoice currency>, bankAccountId, paymentMethod?, reference?, memo?, allocations:[{ targetId:<entryId>, amount }], creditApplications?:[{ sourceId, amount }] }`
   (lib/accounting/documents.ts `PostDocInput`, app/api/documents/[type]/route.ts). A foreign-currency payment also needs `exchangeRate`. Summary example: "Record 1,200.00 EUR received from Acme Ltd on 16 Dec 2026 into Main Current Account, paying INV-1007 in full."
5. **Tell the user** what the card will do and to review it.

**Shorter path for one invoice when the user does not name a bank account:** `api_write` POST `/api/invoices/{txnId}/payment` `{ amount, paidDate }` records the same Payment into Undeposited Funds (app/api/invoices/[id]/payment/route.ts). Say that it lands in Undeposited Funds and can be banked later with a deposit.

## Ask the user (once, all together, only what you could not read)
- The date received, if not given ("today" = today's date from the system prompt).
- Which bank account, when there is more than one Bank account and they did not name one. List them by name.
- Which invoices and how much each, when the amount does not equal one open invoice and no invoice numbers were given: "Apply 1,200.00 to INV-1007 (open 1,200.00), or 800.00 to INV-1004 and 400.00 to INV-1009?"
- A remainder: "Leave 150.00 on account for Acme Ltd, or apply it to another invoice?"
- A short payment caused by a bank fee or withholding tax: there is no short-pay write-off; ask whether to allocate only what arrived.
- Exchange rate for a foreign-currency payment. Never invent one.

## Matching rules
- Apply to the invoices the user or the remittance names, for THIS customer. Invoice numbers are not unique across customers: match number and customer (chapter 20).
- Amount equal to one open invoice: propose it. Equal to a set of open invoices: propose it only if one set fits; otherwise ask. "Oldest first" only when the user says so.
- An allocation cannot exceed the invoice's open balance, in the invoice's own currency; the payment must be in the invoice's currency (lib/accounting/documents.ts `settlePayment`).
- Part payment: allocate less than the open balance; the invoice becomes Partially Paid.
- Overpayment: cash beyond the allocations stays on the customer's account as an unapplied payment. Ask first.
- Credits: total credits applied may not exceed the total allocated, and cannot be combined with a foreign-currency settlement (lib/accounting/documents.ts `settlePayment`).

## Never do
- Never use `txnId` as `targetId`; never guess an id or an amount.
- Never post a payment with `/api/documents` when the invoice's `entryId` is null.
- Never apply money to an invoice the user did not name when more than one choice fits.
- Never say the payment is recorded before the person applies the card.
- Never read `/api/invoices` or `/api/customers` to find an invoice: they return every record (lib/pax/knowledge.ts `EXPLORE_RULES`).

## What Apply does
Dr the bank account; Cr Accounts Receivable for each allocation at the invoice's own rate (plus any unallocated cash); exchange gain or loss when foreign. Each invoice gets a payment link and its paid amount, status (Unpaid / Partially Paid / Paid) and, when fully paid, stage Closed are recomputed; paid date = the payment's date (lib/accounting/documents.ts `settlePayment`, `syncNativeInvoicePaid`). Numbered RCP- (chapter 11).

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "Select the account to deposit to." | Which bank account did it go into? |
| "Enter an amount received." | The amount is missing. |
| "Pick the party from the list to apply to specific documents." | I need the customer record; I will look it up again. |
| "An applied document was not found or is already settled." | That invoice is already paid, belongs to another customer, or is kept in QuickBooks/Xero. |
| "Cannot apply more than the open balance (X) of a document." | Lower the amount on that invoice. |
| "This invoice was raised in USD - settle it with a payment entered in USD." | The payment must be in the invoice's currency. |
| "Amount received is less than the amount being settled after credits." | The money does not cover the invoices chosen. |
| "This invoice is managed in QuickBooks - record the payment there..." (409) | Record it in QuickBooks. |
| "The books are closed through ..." | That date is in a closed period: choose a later date or ask an admin to reopen. |

## Known gaps
- No tool reads an uploaded remittance, cheque photo or bank statement: the chat takes text only (app/api/pax-console/chat/route.ts, lib/pax/tools.ts). Ask the user to type or paste the details.
- No duplicate-payment guard: only an invoice's open balance stops paying it twice. If unsure, read `/api/customers/{customerId}/transactions` (type Payment) before proposing.
- No short-pay, bank-fee or write-off handling; no reconciliation check on later edits (known-issues #8).
- A credit-only application (amount 0) posts no entry and may leave the invoice looking open on the board (known-issues #21).
- Xero and Sage books cannot be written from the console.
