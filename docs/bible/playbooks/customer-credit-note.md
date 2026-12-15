---
id: customer-credit-note
title: Customer credit note or refund, and applying it to invoices
triggers: [credit note, issue a credit, customer returned goods, refund the customer, price adjustment, short delivery credit, wrong item credit, apply the credit to the invoice, write off a billing error]
chapters: [documents-and-posting, receivables-and-collections, tax-currency-and-periods, parties-and-master-data, ai-console-and-mcp]
---
# Customer credit note / refund receipt

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** Documents are not proposable today (lib/pax/policy.ts); the agent drafts and a person applies once the proposal path exists. "needs new tool" marks what is missing.

## Goal
Raise the correct CreditNote (reduces what the customer owes) or RefundReceipt (money paid back), with a reason, the right goods-returned setting, and, if wanted, apply the credit to named invoices.

## What the user gives us
Customer's credit request, return note, our own handwritten credit note, or text.
- **Required:** customer; date; item lines with amount (credit lines name an item); a **reason code**; whether goods came back.
- **For a refund:** the account the money is paid from.
- **Strongly advised:** which invoice it relates to (a credit note does NOT auto-apply), tax as on the original invoice, memo.
- Handwriting: confirm quantity, price, and the invoice number it refers to.

## Steps
1. **Find the customer** and, if named, the original invoice. today: `GET /api/customers/{id}/transactions` (type Invoice) and `analyze` receivables with `number` filter for open ones (lib/pax/tools.ts). needs new tool: `find_invoices`.
2. **Read the original invoice's lines** so item, price and tax match. needs new tool: `get_document` (a native invoice's stored form input is available server side via `documentPayload`, lib/accounting/documents.ts, but no route exposes it to the console).
3. **Decide goods returned.** Ask. Ticked: stock goes back into the lots it was sold from, net of earlier returns, reversing cost of sale. Unticked: a price credit; no stock moves (chapter 11).
4. **Reason code.** One of: `price_adjustment, goods_returned, damaged, wrong_item, short_delivery, billing_error, discount, goodwill, other` (lib/accounting/entry-reasons.ts). The API insists ("Choose why this credit is being given.").
5. **Draft** (needs new tool `draft_document`, types `CreditNote` or `RefundReceipt`).
6. **Apply** (the click): `POST /api/documents/CreditNote` body `{ date, partyType:"Customer", partyId, reasonCode, goodsReturned?, reference?, memo?, pricing?, currency?, exchangeRate?, lines:[{ itemId, qty?, rate?, amount, taxRateId|taxCodeId }] }`. RefundReceipt adds `bankAccountId` (paid-from). Always send `partyId`: a label-only credit cannot be found for later application and returned goods require it (lib/accounting/documents.ts lines 403, 470, chapter 11).
7. **Apply the credit to invoices** (second, separate click; ask first): `POST /api/documents/Payment` with `amount: 0`, `allocations:[{ targetId:<invoice entry id>, amount }]`, `creditApplications:[{ sourceId:<credit note entry id>, amount }]`. Ids from `GET /api/transactions/open?side=customer&partyId=` and `GET /api/transactions/credits?side=customer&partyId=`. A zero-cash application posts no journal entry and returns `id: null` (chapter 11).

## Matching rules
- The credit's lines should mirror the original invoice line (same item, same unit price, same tax) unless the user states otherwise; difference from the original is shown, not silently corrected.
- Credit amount must not exceed what was invoiced for that item; the system does not check amount against the invoice, but for returned stock it refuses more than was sold to this customer through lots: "only N was sold to this customer from tracked stock (net of earlier returns)... Untick 'Goods returned' for a price credit." (lib/inventory/valuation.ts line 684).
- Which invoice to apply to: only the one the user names, or exact amount equals one open invoice and the user confirms. Apply cannot exceed the invoice's open balance or the credit's remaining amount (lib/accounting/documents.ts `settlePayment`).

## Ask the user when
1. **Reason code:** "Why is this credit given?" list the nine codes. 2. **Goods returned?** "Did the goods come back into stock?" (yes: stock returns; no: price credit). 3. **Credit or refund?** "Reduce what they owe (credit note), or pay them back (refund, from which account)?" 4. **Which invoice does it offset?** list open invoices; option "keep it unapplied for now". 5. Amount differs from the original invoice line. 6. Tax: same as the original? 7. Customer has several candidates, or the invoice is synced from QuickBooks/Xero (then the credit memo belongs in that system: ask). 8. Closed period date. 9. Goods returned but the original sale was not tracked through lots: refused; offer a price credit.

## Checks before drafting
Period lock (`GET /api/period-close`); customer currency lock; item exists and has an income account (returns use the sales-returns role for stocked items); original invoice exists and is the same customer; duplicate credit (same customer, date, amount, reason: `GET /api/customers/{id}/transactions`, type Credit Memo); credit does not exceed the invoice total; tax method consistent with the original; multi-currency; the open balance of the invoice the credit will be applied to is not already zero.

## The draft the person reviews
Original document (or the original invoice's lines) beside: customer, date, reason code (label), goods returned yes/no, lines vs original lines (qty, rate, tax), totals, refund account if any, and the proposed application (invoice, open before, credit applied, open after). Highlight: any line above the original, stock-return effect, amounts differing from the paper, an application that fully closes an invoice, closed period.

## What posting does
- **CreditNote:** Dr income (or sales returns for a returned stocked item), Dr tax, Cr Accounts Receivable for gross with the customer as name. Stock lines with `goodsReturned`: stock goes back to the original lots at current lot cost and cost of sales is reversed (chapter 11).
- **RefundReceipt:** Dr income/returns, Dr tax, Cr the bank account.
- A credit note is NOT mirrored into the `invoices` table and is not automatically applied: the Collections Board still shows the invoice as owed until the credit is applied (chapter 11, chapter 20).
- Applying the credit creates `credit` links; a fully covered invoice should become Paid and stage Closed through `syncNativeInvoicePaid`. **But** a zero-cash application posts no entry, and the code only calls `syncNativeInvoicePaid` when an entry exists (`if (entry && (type === "Payment"...))`), so the `invoices` row (paid, status, stage) may NOT update; the Board can keep showing the invoice open while the links graph says settled (lib/accounting/documents.ts lines 914 and 1007). Found by reading, not run; flag it, tell the user to check the invoice, and report it (reconcile check `invoices.paid` vs links, lib/accounting/reconcile.ts).
- Audit event `document_created`; numbering CN- and RFD-.

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "Choose why this credit is being given." | Reason code required. |
| "Unknown reason." | Use one of the nine codes. |
| "Select a customer." / "Choose the customer from the list - returned goods go back into (or out of) the lots that party's transactions moved." | Need the customer record. |
| "Select the account to refund from." | Refund needs a bank account. |
| `<item>: only N was sold to this customer from tracked stock...` | More returned than sold; untick Goods returned. |
| "Every line needs a product or service..." | Credit lines need an item. |
| "A selected credit is no longer available." / "Cannot apply more than a credit's remaining amount (X)." | The credit is used up. |
| "Cannot apply more than the open balance (X) of a document." | Lower the amount. |
| "Applying an existing credit alongside a foreign-currency settlement isn't supported yet..." | Foreign invoices: cash only. |
| "The books are closed through ..." | Date locked. |

## Not possible today
No file or draft tools; documents not proposable; a credit note cannot be applied from its own form (chapter 11); no link from a credit to the invoice it corrects, no check against the invoiced amount; zero-cash application may not refresh the invoice row (above); credits for synced QuickBooks/Xero invoices must be entered there.
