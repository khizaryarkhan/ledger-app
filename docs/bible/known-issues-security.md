# Known access and permission issues (internal: owner only)

**Not given to the AI agents or any tenant's chat.** These are weaknesses in who can see or write what. They belong on the owner's fix list, and describing them to a customer's assistant would help someone use them. `scripts/bible/build.ts` leaves this file out of the bundle the agents read.

Found 2026-12-15 while writing the bible. Nothing has been changed.

- **V** = verified by reading the code at the place named.
- **R** = reported by the chapter author from the code, not yet re-checked.

| # | Issue | Where | Status |
|---|---|---|---|
| 1 | The **People list returns every person in the organisation** to any member with the Resources module; it is not narrowed by the caller's people scope. Only the cost rate is hidden from non-admins. Machine usage and downtime reads also skip the team check. | `app/api/resources/route.ts` (GET) | V |
| 2 | A custom role with **edit on any one module can write to every shared route** (customers, ledger documents, products), because the check only asks for "edit somewhere". | `lib/roles.ts` (`canWriteShared`), `lib/api.ts` | V |
| 10 | The control-account guard is narrower than described elsewhere: it covers only role-mapped stock accounts, not item-level account overrides; `inventoryControlAccountIds` is defined and unused. | `lib/ledger.ts`, `lib/inventory/` | R |
| 11 | `bulk-send`, `batch-update` and `notify-owners` have **no per-invoice rep-scope check**. | `app/api/invoices/*` | R |
| 12 | An expired subscription is **not blocked at the API**: only the browser gate and background jobs enforce it, and `past_due` is deliberately allowed. | `lib/api.ts`, `components/subscription-gate.tsx` | R |
| 19 | The console's customer action is **mislabelled and broader than it says**: the allowlist entry reads "switch a customer's automatic reminders" but its pattern is any `PATCH /api/customers/{id}`, which edits status (including On Hold), credit limit, payment terms, currency, tax number and email, and ignores `autoReminders`. A model could propose those changes; only a person's click applies them, but the card is labelled for something else. Narrow or remove the entry. | `lib/pax/policy.ts`, `app/api/customers/[id]/route.ts` | V |
| 8 | Edit and delete **do not check whether a line was bank-reconciled**, so reconciled lines are unprotected. | `lib/accounting/documents.ts` | R |
