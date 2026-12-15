---
id: supplier-credit-note
title: Record a supplier credit note (VendorCredit)
triggers: ["supplier credit note", "credit from <supplier>", "we returned goods to <supplier>", "supplier gave us a refund on the bill", "vendor credit", "debit note to supplier"]
chapters: [11-documents-and-posting, 30-purchasing-and-payables, 32-parties-and-master-data, 40-inventory-and-costing, 42-posting-groups-and-account-roles, 72-ai-console-and-mcp]
---
# Record a supplier credit note (VendorCredit)

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING POSTS WITHOUT THE PERSON'S CLICK.** Draft, show, wait for Apply. (chapter 72)

## Goal
Record what a supplier owes us back (price allowance, discount, error correction or returned goods) as an unapplied supplier credit, and say clearly that it still has to be applied to a bill.

## What the user gives us
- The credit note file or typed details. Required: supplier, credit note number, date, lines (item or description, quantity, amount), total, and WHY (reason). Optional: the bill it relates to, tax, currency, received date.
- Read from the document as in `bill-from-uploaded-document` (needs new tool: `read_uploaded_document`).

## Steps
1. Supplier: today `GET /api/payables/suppliers?search=`, verify with `GET /api/parties/suppliers/[id]`. The credit and the bill must be the same supplier and currency. (chapter 32)
2. Duplicate check on the credit's own reference. needs new tool: `find_supplier_bill_duplicates` (it must also search `VendorCredit` entries; the native post does not refuse a repeated reference, known-issues #5). (lib/accounting/documents.ts)
3. Find the original bill when the credit refers to one: `GET /api/payables/bills?supplierId=` (rows: `billNumber`, `billDate`, `total`, `balance`, `accountingStatus`; the supplier's own reference is not returned, needs new tool: `find_supplier_bill_duplicates`) and `GET /api/transactions/open?side=vendor&partyId=` (open bills with `open` balance). (app/api/payables/bills/route.ts, app/api/transactions/open/route.ts)
4. Decide the reason code with the user if not clear from the paper: one of `price_adjustment, goods_returned, damaged, wrong_item, short_delivery, billing_error, discount, goodwill, other`. The API route refuses a credit with no reason. (lib/accounting/entry-reasons.ts, app/api/documents/[type]/route.ts)
5. Decide `goodsReturned` (true only if goods physically went back). If true: lines need `itemId` and `qty` for a stocked item, `partyId` is mandatory, stock leaves the lots THAT supplier supplied at lot cost; any gap between the credit and the lot cost goes to Purchase Price Variance. If false (price credit): a stocked line credits Purchase Price Variance, not inventory, and no stock moves. (lib/accounting/documents.ts `planDocumentInventory`, line 315)
6. Return location: header `locationId` names where the goods left from; a Quarantine location is refused as the source. (lib/accounting/documents.ts)
7. Tax: same method as the original bill; credit the input tax the supplier reversed. (chapter 12)
8. Build the draft for `POST /api/documents/VendorCredit`: `date`, `partyType:"Vendor"`, `partyId`, `reference` (credit note no.), `reasonCode`, `goodsReturned`, `receivedDate?`, `currency/exchangeRate?`, `memo` (mention the bill number), `lines[]` as for a Bill (`itemId|accountId`, `qty`, `rate`, `amount`, tax). Show the draft; needs new tool: `propose_document`.
9. After posting: ask whether to apply it to a bill now (below). Applying is a SECOND document, a `BillPayment` with `creditApplications`; see `pay-a-supplier-bill`. The credit is not linked to the bill by posting. (chapter 11 "Credit note is NOT automatically applied"; lib/accounting/documents.ts `settlePayment`)

## Matching rules
- Supplier: exact tax number/account number, else name; same discipline as every playbook. (chapter 32)
- Which bill: the credit names the bill's reference/number; or total and lines equal part of one bill's lines; or the same supplier's single open bill with `open` >= credit total. More than one candidate -> ask.
- Currency must equal the bill's; a foreign credit cannot be combined with other credit applications on a foreign settlement (refused later). (lib/accounting/documents.ts `settlePayment`)
- Stock return: quantity cannot exceed what the supplier's lots still hold; the system takes from that supplier's lots only.

## Ask the user when
- Reason unclear: "Why is <supplier> crediting you?" Options: the nine reasons in plain words.
- Goods: "Did the goods go back?" Options: "Yes, goods returned (stock decreases, from <location>)", "No, price or discount only".
- Which bill (see Matching): options each open bill with number, date, open balance.
- Credit larger than the bill's open balance, or no open bill: "Leave it as unapplied credit on the supplier's account?"
- Supplier credit shows more tax or a different rate than the bill.
- Credit total on the paper does not equal the sum of lines.
- Dates: credit dated in a closed period.

## Checks before drafting
1. Duplicate credit reference. 2. Same supplier and currency as the bill. 3. Credit not larger than what was billed on that bill (warn). 4. Reason chosen. 5. For `goodsReturned`: supplier picked from list, stock item has lots from that supplier, return location not Quarantine. 6. Period lock. 7. The bill has no payment already applied? A payment on the bill does not block a credit (the credit is its own document), but tell the user the net amount payable. 8. Mixed tax methods on one document (known-issues #7).

## The draft the person reviews
Original credit note beside: supplier, credit number, date, reason (label), goods returned yes/no, lines (item/account, qty, amount, tax), total, bill it relates to (informational, in memo), the journal (Dr A/P, Cr expense or inventory or price variance, Cr input tax) and, if goods returned, which lots stock leaves from. Highlight: any gap against lot cost (goes to variance), credit exceeding the bill, unapplied status ("not yet applied to any bill").

## What posting does
Dr Accounts Payable (vendor as Name) for gross; Cr expense / inventory / Purchase Price Variance per line; Cr input tax. Creates an unapplied supplier credit usable by a BillPayment `creditApplications`. Not mirrored into `ap_bills`. Stock-return lines issue lots and book movements. Number series `VC-`. (chapter 11 "Supplier credit", lib/accounting/documents.ts)

## Refusals and what to tell the user
- "Choose why this credit is being given." -> ask the reason.
- "Choose the supplier from the list — returned goods go back into (or out of) the lots that party's transactions moved." -> need `partyId`.
- A shortage on the supplier's lots: the system refuses with available, allocated and requested quantities; offer to record a price credit instead. (lib/inventory/valuation.ts `refuseShortfall`)
- Purchase Price Variance not mapped on the posting group -> admin maps it. (chapter 42)
- Closed books message; "Received date can't be in the future."

## Not possible today
- No duplicate lookup on supplier references (#5); no automatic application of a credit to a bill (needs a BillPayment, chapter 11 gaps).
- Console cannot propose `/api/documents/VendorCredit` (not in `PROPOSABLE`). (lib/pax/policy.ts)
- Sourcing check exempts vendor credits, so a credit can name an item never bought from that supplier; the agent should ask if the item is not linked. (lib/inventory/sourcing-server.ts)
