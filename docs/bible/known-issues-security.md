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
| 19 | **Since 2026-12-15 the console can propose almost any change** (a deny-list replaced the allowlist, commit `b6faa4ba`): customer status (On Hold), credit limit, terms and email; bills, invoices and payments; email sends; QuickBooks changes for admins. A person's click still applies it, as that person, and the app's role checks still decide, but the card shows the stored request, not a preview of what posts. A model that obeys text planted in a supplier document or an email could put a harmful proposal on the screen, and the safeguard is a person reading the card. Consider an extra confirmation for money documents, email and status or credit-limit changes. (The earlier mislabelled "auto-reminders" entry no longer exists.) | `lib/pax/policy.ts`, `app/api/pax-console/actions/[id]/route.ts` | V |
| 8 | Edit and delete **do not check whether a line was bank-reconciled**, so reconciled lines are unprotected. | `lib/accounting/documents.ts` | R |

### Found 2026-12-16 while writing chapters 33 and 75

| # | Issue | Where | Status |
|---|---|---|---|
| 20 | **Fixed 2026-12-16.** The no-login bill approver link's per-bill submit updated any bill id the request named (no organisation or link check), so one valid link could approve or reject other bills, including another organisation's. It now refuses a bill outside the link or decided twice, and every bill read and write is scoped to the link's organisation. Pinned by `tests/approver-submit-scope.test.ts`. | `app/api/approver/[token]/submit/route.ts` | V, fixed |
| 21 | Send-for-approval and supplier queries have **no role check**. | `app/api/payables/*` | R |
| 22 | QuickBooks, Xero and Sage **connect, disconnect and sync have no admin check on the server**; only the screen hides the buttons. | `app/api/qbo/**`, `app/api/xero/**`, `app/api/sage/**` | R |
| 23 | **Any member can replace the organisation's connected Gmail or Microsoft mailbox** (one per organisation; the last to sign in wins). Email templates have no admin check either. | email connect and template routes | R |
| 24 | **Deleting a user removes their account and every membership in every organisation**, not only this one. | team user delete route | R |
| 25 | The next document number can be set back to one already used, with no warning (document numbers are not unique). PAX Console can no longer propose it (refused in `NOT_PROPOSABLE` since 2026-12-16). | `app/api/numbering/route.ts` | R |

