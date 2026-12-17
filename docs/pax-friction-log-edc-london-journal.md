# PAX Console friction log: entering the EDC London journal (26-30 Nov 2026)

Source: `Engineering Design Consultants London Ltd_Journal.xlsx` (90 balanced transactions: 28 invoices, 26 bills,
16 bill payments, 12 journals, 3 payments, 2 credit notes, 2 expenses, 1 sales tax payment; a trailing "TOTAL" row is not a transaction).
Target: Test Organization (production DB, safe test org), driven through PAX Console as a user would.

## Done so far (all through PAX cards, applied one by one)
- 12 customers, 23 suppliers (Jansi Rani already existed, skipped by the agent).
- 45 accounts (chart had 36 bakery accounts; now 81). Debtors maps to the system A/R, Creditors-1 to A/P.
- Item "Design Fees" (Service, income account Fees).

## Not done / blocked
- Tax rate "VAT 20%": PAX cannot raise it (see 5, 6). No invoice, bill, payment, journal or credit note posted yet.
- Projects (16) not created; reconciliation not started.

## Friction found (what to improve)
1. **Step limit (8) is spent on look-ups.** One search per name even when told "skip the duplicate search"; a 12-customer request
   stopped at 10 cards ("I reached my step limit"). Telling it "no lookups, name only" gave 8-9 cards per message. Fix: a bulk
   create tool (one call, many records) or one duplicate search for a whole list.
2. **Every card needs its own Apply click.** 80+ clicks so far. Fix: "Apply all" for a batch of cards from one request.
3. **The agent forgets what was applied.** It said "cards raised, not confirmed as applied" and offered to re-propose records that
   already existed (duplicate risk). Fix: put applied results (record name, done/failed) into the next turn's context.
4. **Names are normalised silently.** "zChristopher  Scott" and "Outside Services  - External Associates" (two spaces) were saved
   with one space. Reconciling by name against the source will not match exactly.
5. **No recipe for a tax rate.** The agent called "how the app works" a dozen times, then timed out ("took too long"). Same
   for the first try at item plus tax rate in one message (ran out of steps, no card). Narrowing to one record per message worked
   for the item.
6. **A tax rate cannot point at a custom VAT account.** `ap_tax_rates` has no account field; VAT posts to the system
   "Sales Tax Payable". The journal uses "VAT Control - HMRC". Getting that account needs the native tax engine (agency, component,
   code: three records). Fix: let a tax rate name its account, or give PAX a single "set up VAT" recipe.
7. **Account hierarchy is flattened.** "Travel & Ent:Staff Travel Expenses - General" is stored as one name with a colon, not
   parent and child, so reports do not roll up. Fix: parent picker or colon parsing.
8. **Invoices are item-only** (by design), so each invoice line needs a product. It meant creating "Design Fees" first; a source
   with only account lines (the journal) cannot be loaded as-is.
9. **Slow.** Each message takes 20-60 seconds; the JS-injected "wait then Apply" loop is the only reason this was tolerable.

10. **PAX could not produce an invoice card at all (two tries).** Asked for invoice 4642 (customer, item Design Fees, 9,680.00,
    tax rate, date, number). Both times it ended "I reached my step limit" after ~14 calls: customer, item, tax rates, tax codes,
    numbering, projects and about ten "Checked how the app works", the last one refused or failed. The change recipe for
    `POST /api/documents/Invoice` exists in `lib/pax/knowledge.ts`, but the agent still explores instead of proposing. Telling it
    "do not look up numbering, projects or tax codes" did not stop it. Fix: a dedicated "create invoice" tool or profile that takes names
    (customer, item, tax rate) and resolves ids server-side in one step; raise the step limit for document creation; make the bible
    lookup return a ready recipe instead of a chapter.
11. **Tax rate created at 23% as instructed (VAT 23%)**, flat, no account. The journal's invoices are at 20% VAT (e.g. 9,680.00 net,
    1,936.00 VAT), so invoices at 23% will not match the journal totals. A 20% rate is also needed.

12. **After the prepare_document fix (e97b8d9b): invoice 4642 raised and applied in about 20 seconds, then 27 more in 9 messages of 3
    invoices each (one card per invoice, one Apply each).** All 28 posted: net 390,631.35 and total 468,757.61 match the journal;
    VAT is 78,126.26 against the journal's 78,126.29 (3p of per-line rounding on a few invoices).
13. **Currency is wrong.** Test Organization is USD, so the agent labelled every amount USD and the invoices are USD. The journal is
    GBP. Fix: say the currency in the prompt, or set the organisation currency before loading.
14. **Due dates defaulted to 30 days** (29 Dec 2026), not the journal's. **Projects are not attached** (invoice projectId empty): the
    tool has no project field, and the customer-name-only lookup cannot pick one.
15. **Cards could only be applied by script**: each Apply is a click; an "Apply all" for one message's cards would have saved about 30 clicks.

## Decisions needed before the transactions
- VAT mapping (item 6): post to Sales Tax Payable (simple, does not match the journal) or build agency/component/code with the
  VAT Control account (matches the journal, PAX cannot do it today).
- Whether to continue through PAX card by card (est. 40+ more rounds) or add a bulk path first.

## Run 2 (2026-12-17): duplicates, projects, bills, payments, journals

Result: the whole journal is posted in Test Organization and the trial balance balances (557,712.91). Currency stays
USD (customers are locked to USD); the journal is GBP.

16. Duplicate guard: re-asking for invoice 4642 raised no card (the model found it first). The apply-time guard was not exercised live.
17. 13 projects raised only 3 cards: 14 lookups spent finding customer ids. Fixed with `prepare_project` (names in, up to 10 cards per call, the per-conversation waiting-card cap).
18. Bills use ledger accounts, not items. `prepare_document` now takes `account` on purchase lines and `bankAccount` for expenses.
19. "Apply all" leaves stale cards: the Apply buttons stay until the page is reloaded although the documents exist.
20. Cards show backend id fragments ("linked record (...ae7c)") for customer, project, supplier, account and tax rate; they should show names.
21. Customers are locked to USD, so a GBP document is refused at Apply.
22. Due dates default to +30 days; the journal has none.
23. Payments and journals had no one-call tool and stalled on step limits. Added `prepare_payment` (settles the single open document of that exact amount, or the ones named, else on account) and `prepare_journal` (balanced, names not ids). Two same-day payments of the same amount to different bills are kept apart by the duplicate key.
24. The journal gives no credit reason or journal purpose; "other" was used for both credit notes and most journals.
25. VAT posts to Sales Tax Payable, not "VAT Control - HMRC"; the 50,021.48 VAT payment debits VAT Suspense, which now carries that balance.
26. Canada Life payment of 365.92 and the Glackin receipt of 64,800.00 have no matching open document and sit on account.
27. A long "Apply all" run can exceed the 45-second browser-tool limit; wait and poll instead.
