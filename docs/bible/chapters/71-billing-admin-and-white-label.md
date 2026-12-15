---
id: billing-admin-and-white-label
title: Billing, the admin portal and white-label branding
modules: [all]
code: [lib/billing.ts, lib/stripe.ts, app/api/billing, app/api/admin, app/api/webhooks/stripe/route.ts, lib/admin/provisioning/provision-customer.ts, components/subscription-gate.tsx, middleware.ts, app/login/page.tsx]
---
# Billing, the admin portal and white-label branding

## What this is
Prime Accountax charges each organisation (the "customer") through Stripe. Platform staff (the vendor's own team) run an admin portal where they create customers, assign modules, issue invoices and manage subscriptions. Customers never edit billing state by hand: Stripe is the source of truth and the app mirrors it. This chapter is about the vendor-to-customer relationship, not about a customer's own invoices to their debtors (those are accounts receivable, chapters in the 1x-3x range).

## Vocabulary
- **Subscription**: the local row in `subscriptions` mirroring a Stripe subscription, or a manual grant. `source` is `stripe` or `manual`.
- **Manual subscription**: an admin-granted access period (`manual_expires_at`; empty = unlimited). Never overwritten by Stripe sync.
- **Access level**: `full`, `warning`, `readonly`, `blocked` (derived, see below).
- **Temp access**: an approved, time-limited grant letting a blocked org in (`temp_access_requests`).
- **Platform admin / super admin**: vendor staff; `platform_admin` and `super_admin` roles. `super_admin` additionally runs destructive platform routes.
- **Subdomain**: an optional `organisations.subdomain` giving `<name>.primeaccountax.com` branded login pages.

## How it works
### Customer onboarding and the first payment
1. An admin creates the customer (organisation, users, modules) from the admin portal; the org and its users start not Active.
2. The admin issues a Stripe invoice (`POST /api/admin/billing/create-invoice`). For recurring plans this is a standalone `send_invoice` invoice with a real `days_until_due`, tagged `metadata.purpose = subscription_first_invoice`. No Stripe subscription exists yet.
3. When Stripe's `invoice.paid` webhook arrives (`app/api/webhooks/stripe/route.ts`), the app (a) activates the org and invites its pending users with a password-set link valid 72 hours (`activateOrgOnPayment`), and (b) for a first invoice, creates the real `charge_automatically` subscription using the payment method just used, with `trial_end` one interval out so the period already paid is not billed twice.
4. Later periods are billed by Stripe automatically; webhooks keep `subscriptions` in step (`syncSubscriptionFromStripe`).

### What access does a subscription give
`getSubscriptionAccess()` (lib/billing.ts): manual = full until expiry then blocked; Stripe `active` or `trialing` = full; `past_due` = warning; `unpaid` = readonly; `canceled` or `incomplete_expired` = blocked; anything else = full. **Where it is enforced**: the browser gate `components/subscription-gate.tsx` calls `GET /api/billing/access`, which blocks `canceled`, `cancelled`, `incomplete` and `incomplete_expired` (not `past_due`, which only warns) and offers plans, a payment page or a temp-access request; and background jobs (collections chase, recurring documents, hours-over-plan) call `requireActiveSubscription(orgId)`. Ordinary API routes do not check the subscription.

### Cancelling
Customers cannot cancel themselves in the UI. `POST /api/billing/cancel-request` (org admins) records a request; ending a subscription is an admin-portal action ("Cancel and revoke").

### White-label (Phase 1)
Only the pre-login pages are branded: `/login`, `/register/success`, `/forgot-password`, `/reset-password`. Middleware parses the host (`<sub>.primeaccountax.com`, excluding reserved words `app admin www api mail static assets`) and sets `x-org-subdomain`; `app/login/page.tsx` looks up the org by that header and shows its name and logo, falling back to default branding on any miss. Inside the app the shell already shows the org's `logoUrl` and `displayName`. A platform admin sets the subdomain with `PATCH /api/admin/organisations/[id]/subdomain`. The admin portal itself lives on `admin.primeaccountax.com`, rewritten to `/admin`.

## Rules the system enforces
- Stripe is the source of truth for billing; local billing rows are a mirror and billing state is never hand-edited (app/api/webhooks/stripe/route.ts, lib/billing.ts).
- Card data never touches the app (hosted Stripe pages and Stripe-held payment methods) (lib/stripe.ts, app/api/billing/portal).
- A subscription row with `source = manual` is never overwritten by Stripe sync (lib/billing.ts `syncSubscriptionFromStripe` filters on `source = stripe`).
- If an org already has a live Stripe subscription, creating a second recurring invoice is refused with a pointer to the existing-subscription invoice tool (app/api/admin/billing/create-invoice/route.ts).
- Subscription failures in webhooks write `billing_audit_logs` rows (not just console logs) so a missed activation is visible (app/api/webhooks/stripe/route.ts, lib/billing.ts `logBillingEvent`).
- A reusable payment method exists only if the customer opted to save it on Stripe's hosted invoice page; code cannot force that (Stripe account setting) (app/api/webhooks/stripe/route.ts).
- Billing routes are on the AI deny-list: no AI connection can read or change billing (lib/mcp/policy.ts `/api/billing`, `/api/admin`).
- `/api/admin/**` requires `platform_admin` or `super_admin` in middleware and again in each route (`requirePlatformAdmin`, re-reads the database) (middleware.ts, lib/billing.ts).
- Subdomains are lowercase letters, digits and hyphens, at most 63 characters, unique, and not reserved (app/api/admin/organisations/[id]/subdomain/route.ts).
- Full Access (`company_user`) may view billing and pay; cancellation request is `company_admin` or `super_admin` only (app/api/billing/cancel-request/route.ts).
- Provider (QuickBooks/Xero) outbound email branding is not white-labelled: system mail says Prime Accountax (lib/system-mailer.ts).

## What it reads and writes
`subscriptions`, `billing_audit_logs`, `stripe_webhook_events`, `cancellation_requests`, `temp_access_requests`, `organisations` (status, subdomain, enabled_modules, logo), `users` (activation, reset tokens), CRM tables (`opportunities`, `landing_page_requests`, accounts, activities) touched on first payment. See generated/schema.md.

## Screens and routes
Customer side: Settings → Billing (`/settings/billing`), `/api/billing/{plans,checkout,portal,invoices,access,reactivate,temp-access,cancel-request}`. Admin side (`/admin/*`, `/api/admin/*`): customers and one customer's page (modules card, subdomain editor, billing, link subscription), subscriptions, billing invoices, cancellations, temp access, leads and opportunities (CRM), campaigns, audit, reconcile, platform users, org groups. Modules are assigned per org at `PATCH /api/admin/organisations/[id]/modules`.

## Ask the user when…
- A user asks why they are blocked or billed: you cannot see Stripe; tell them to open Settings → Billing or contact their administrator. Never guess a billing status.
- A user wants a subdomain, a module or a plan change: it is a platform admin action, not something they or you can do.

## Never do / the system refuses
- Never change billing, cancel, refund, issue invoices or touch users for the vendor via an AI tool: those routes are refused.
- Never promise a module, price or access date.

## Known gaps, not built
- Outbound email and PDFs are not white-labelled per org; custom customer-owned domains are not built (only `<sub>.primeaccountax.com`).
- The wildcard DNS and Vercel domain for `*.primeaccountax.com` is a manual step outside the code.
- Subscription state is not enforced by `requireOrg()`; a blocked org's API calls from outside the browser gate still succeed.

## Discrepancies
- CLAUDE.md implies the subscription gate protects the product; in code only the browser gate and background jobs enforce it, and `past_due` is deliberately not blocked (app/api/billing/access/route.ts).
- CLAUDE.md says Full Access "can view billing, pay, manage payment method and view invoices"; verify per route before telling a user, as individual routes decide (app/api/billing/*).
