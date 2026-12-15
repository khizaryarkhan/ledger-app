---
id: expense-or-receipt
title: Record an expense or till receipt that was paid at the time (Expense)
triggers: ["record this receipt", "I paid for this by card", "petty cash expense", "fuel receipt", "paid on the spot", "expense claim receipt", "bank debit for <supplier>"]
chapters: [11-documents-and-posting, 12-tax-currency-and-periods, 30-purchasing-and-payables, 32-parties-and-master-data, 40-inventory-and-costing, 72-ai-console-and-mcp]
---
# Record an expense or receipt paid at the time (Expense)

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** The agent drafts; the person applies. (chapter 72)

## Goal
Record a purchase that was settled immediately (card, cash, bank debit) as one `Expense` document that debits the cost and credits the paying account, with no payable.

## What the user gives us
- A receipt photo or PDF, or typed details. Required: date, total, what it was for (lines or one description), and the account it was paid from (bank, card or cash account). Optional: supplier (a name is enough, a record is better), receipt number, tax shown, currency, project/class.
- Read fields as in `bill-from-uploaded-document` (needs new tool: `read_uploaded_document`). Receipts are often faint or cropped: unreadable totals are a question, not an estimate.
- If the paper is an invoice with a due date that is still unpaid, it is a Bill: use `bill-from-uploaded-document`. Ask, never assume. (chapter 11 "Ask the user when")

## Steps
1. Bill or Expense? Ask only if the paper does not say "paid". Paid at the time = Expense. Paid later = Bill. An Expense is NOT mirrored into Payables and is never in the open-bills list. (chapter 11 "Expense")
2. Paying account: `GET /api/accounting/accounts`; offer Bank, Credit Card and cash accounts. A card statement line or the user's words ("the company Visa") identify it; otherwise ask.
3. Supplier (optional but preferred): `GET /api/payables/suppliers?search=` / `GET /api/parties/suppliers`. If none matches, offer to record with a typed `partyLabel` (the supplier name) and no record; do not create a supplier unprompted (admins only). A one-off shop is normally label-only. (chapter 32)
4. Duplicate check: needs new tool: `find_supplier_bill_duplicates` extended to Expenses (same account, date within 3 days, same total, same supplier/label, same reference). The native post never refuses a duplicate (known-issues #5). Today only `GET /api/payables/suppliers/[id]/transactions` for a supplier with a record, which lists Expenses. (lib/payables/transactions.ts)
5. Lines: one per distinct expense category on the receipt (or one line for the total). Expense account per line from `GET /api/accounting/accounts`; use the supplier's earlier Expenses as the suggestion, never invent. An item line (`itemId`) is allowed; if the item is stocked, the debit goes to its inventory account and a lot is created (see Checks).
6. Tax: if the receipt shows tax, use the org's method (`GET /api/accounting/tax-rates` or `/tax-codes`); receipts print gross, so ask or read whether lines are tax-inclusive and set `pricing:"inclusive"` with the tax-inclusive amounts. Reconcile: lines + tax = total paid.
7. Currency: home unless stated; foreign needs multi-currency on, a stated rate, and a supplier currency that matches (chapter 12).
8. Draft `POST /api/documents/Expense`: `{ date, bankAccountId, partyType:"Vendor", partyId?|partyLabel?, reference, receivedDate?, memo, pricing?, currency?, exchangeRate?, lines:[{ accountId|itemId, description, qty?, rate?, amount, taxRateId|taxCodeId, classId?, projectId? }] }`. needs new tool: `propose_document`.
9. After the click: attach the receipt image to the new document (needs new tool: `attach_source_document`).

## Matching rules
- Paying account: exact match on the card's last digits or name given by the user; never pick between two cards.
- Supplier: as in every playbook, never accept a fuzzy name silently; a label-only supplier is an acceptable, explicit outcome.
- Category (expense account): same supplier's most recent Expense account is a suggestion only. Never auto-choose for a supplier with no history.
- Duplicate: same paying account, same total to the cent, date within 3 days, same supplier or label = ask.

## Ask the user when
- Paid or not paid yet? Options: "Already paid (Expense)", "Still to pay (Bill)".
- Paying account unknown or ambiguous: options = bank/card/cash accounts.
- Expense account for each line: options = the supplier's last accounts, "Pick another".
- Does the printed price include tax? Which tax rate?
- Several items on one receipt that belong to different purposes (personal, other project): "Charge all to <account>?" Options: "Split by line", "All to one account".
- Currency and rate for a foreign receipt.
- Possible duplicate found.
- A receipt for a stocked item: "Is this stock you will count (it creates a lot now) or a consumable?" Options: "Stock (goods received)", "Expense it".
- Personal or non-business content on the receipt: ask before booking anything.

## Checks before drafting
1. Totals reconcile (lines + tax = paid). 2. Date after period lock (`GET /api/period-close`). 3. Paying account active and not a header account. 4. Duplicate. 5. Sourcing: an item line is refused if the item is not purchasable or, for a restricted item, not linked to that supplier. (lib/inventory/sourcing-server.ts, applies to Expense) 6. Stocked item: debit goes to inventory and a lot is created, with errors swallowed (known-issues #3): verify a lot afterwards with `GET /api/inventory/lots`; location from header `locationId` or the default. 7. Tax method single on the document (#7). 8. `receivedDate` is accepted on Expense but is optional and must be on or after the date and not later than tomorrow UTC. 9. Receipts older than the lock cannot be booked; offer a later date or admin reopen.

## The draft the person reviews
Beside the receipt image: date, paying account, supplier (record or typed label), reference (receipt number), each line (receipt text -> account/item, amount, tax), subtotal, tax, total paid, and the journal (Dr expense, Dr input tax, Cr bank/card). Highlight: fields inferred rather than read, tax-inclusive assumption, label-only supplier, possible duplicate, stocked lines.

## What posting does
`POST /api/documents/Expense` (series `EXP-`): Dr expense account (or inventory for a stocked item), Dr input tax, Cr the paying account for gross. No payable, no `ap_bills` row, nothing to apply later. Stocked item lines also create a FIFO lot. Editable until settled; delete is admin only and gated by the lock date. (chapter 11 "Expense", lib/accounting/documents.ts)

## Refusals and what to tell the user
- "Select the account it was paid from." -> choose the bank/card account.
- "Add at least one line with an account and amount." -> every line needs an account or item.
- Sourcing refusal naming an item; unmapped posting group for a stocked item (chapter 42).
- Closed books message; foreign-currency refusals (multi-currency off, no rate, party locked to another currency).
- Delete refused when reconciled? Not checked by the system (known-issues #8): warn the user that a later edit of a reconciled line will not be blocked.

## Not possible today
- No upload/reading of receipts, no dry run, and the console cannot propose `/api/documents/Expense` (not in `PROPOSABLE`).
- No duplicate guard for expenses (#5); no bank-feed or card-statement matching; no mileage or per-diem rules.
- Expense claims by employees (reimbursement to a person) have no dedicated document: ask the user how it should be booked (Expense paid from a clearing/loan account is a decision for the accountant, never the agent).
