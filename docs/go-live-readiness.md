# Go-live readiness (audit of 2026-12-20)

**Surface area:** 225 pages, 585 API routes, 12 modules. Too much to be confident in all at once, so go live with a
**small, proven core** and switch the rest off per organisation (Admin > Customers > Modules; no code change needed).

**Automated state:** `tsc --noEmit` clean. 193 test files, 2,576 tests, all passing.
**What the tests cannot tell you:** most screens built since October are recorded in CLAUDE.md as "typechecked, not
clicked through in a browser". Passing tests is not the same as a working workflow.

## 1. Decide the scope (the streamlining)

| Tier | Modules / workflows | Go-live stance |
|---|---|---|
| **A. Core** | Collections Board, Customer Inbox, Send Invoices (bulk), Email History, Automations/chase, Dashboard, customer portal, QBO/Xero sync, Stripe billing, login/roles | Ship. Walk every flow below before the day. |
| **B. Only if a client uses it** | Payables (bills, approvals, payment runs) | Several screens read fields/routes that do not exist (Approval Inbox, Workflow Rules, Settings threshold, payment-run detail, Reports). Fix or hide first. |
| **C. Switch OFF for go-live** | Native Accounting, Supply Chain/Manufacturing, EDI + gateway, Resources, PAX Intelligence writes, Studio, Data Studio | Not needed by a Receivables+QBO client; each has "not clicked through" notes. Leave the module unticked per org. |

PAX: writes are ON by default (migration 0157) and can propose nearly any change. Recommend setting
`writes_enabled` false for go-live orgs until the risk in known-issues-security #19 is accepted.

## 2. Fix before go-live (small, high value)

Security (from `docs/bible/known-issues-security.md`):
1. **#22** QBO/Xero/Sage connect, disconnect, sync have no server-side admin check.
2. **#11** bulk-send / batch-update / notify-owners lack per-invoice rep-scope check (a collector can act on others' invoices).
3. **#23** any member can replace the org's connected mailbox; email templates have no admin check.
4. **#24** deleting a user removes them from EVERY organisation.
5. **#12** expired subscription not blocked at the API (browser gate only).
6. **#2** custom role with edit on one module can write all shared routes.

Data integrity (`docs/bible/known-issues.md`): **#5** repeated supplier bill reference not refused; **#4** opening
balances deleted before the replacement posts; **#3** stocked Bill can post with no lot; **#8** reconciled lines editable.
Only #5 matters if Accounting/Payables stay off.

Operational:
- Run `npm run db:verify -- --env .env.production.vercel` (migrations up to 0157; 0152-0154, 0156, 0157 were never
  verified against production).
- Run `/admin/reconcile` for the go-live org.
- Confirm env vars: `SYSTEM_SMTP_*`, `NEXTAUTH_URL`, `ENCRYPTION_KEY`, Stripe webhook secret, Inngest keys.
- Stripe: account setting "always save payment method" for invoices (the ACC incident).

## 3. Smoke-test script (one person, Test Organization, ~2 hours)

1. Sign up / log in / forgot password / role restrictions (admin, collector, employee).
2. Connect QBO; full sync; invoice counts match QBO (`/api/qbo/verify`).
3. Board: List view opens first; filter, change stage, log chase, promise, dispute, escalate.
4. Send Invoices: one customer with 2 projects; check grouping, `{ref}`, PDF + pay link, Email History row.
5. Customer portal link: promise-to-pay and dispute; shows up in Customer Inbox.
6. Customer Inbox: reply, note, resolve dispute.
7. Automations: pause/resume, chase dry run.
8. Dashboard / AR aging as-at date agrees with Board.
9. Billing: Stripe invoice, payment, webhook activates org.
10. Mobile login if the collectors use the app.

## 4. Remaining risks to accept knowingly
- Deploys run migrations inside `vercel-build`: a bad migration fails the deploy after the push. Freeze schema changes this week.
- No feature flags beyond per-org modules; no staging mirror of production data.
- Freeze: after the smoke test passes, ship only fixes.
