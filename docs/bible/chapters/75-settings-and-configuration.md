---
id: settings-and-configuration
title: Settings and configuration — every Settings screen, who may change it, and what it changes; the two self-service portals
modules: [all]
code: [app/(app)/settings/, app/api/org/settings/route.ts, app/api/org/users/, app/api/org/roles/, app/api/org/impersonate/route.ts, app/api/org/email-settings/route.ts, app/api/org/smtp/route.ts, app/api/numbering/route.ts, app/api/period-close/route.ts, app/api/regions/route.ts, app/api/countries/route.ts, app/api/gmail/, app/api/microsoft/, app/api/qbo/, app/api/xero/, app/api/sage/, app/api/mcp/settings/route.ts, app/api/mcp/connections/route.ts, app/api/email-templates/, components/currency-settings.tsx, components/financial-year-settings.tsx, components/numbering-settings.tsx, components/ai-switches.tsx, components/config-menu.tsx, lib/stages.ts, lib/accounting/numbering.ts, lib/mailer.ts, lib/pax/policy.ts, lib/mcp/policy.ts, middleware.ts, app/(portal)/my-time/, app/(rep-portal)/]
---
# Settings and configuration

Verified against the code on 2026-12-16.

## What this is
Settings are the organisation's own rules: who it is, who works there, how its books are numbered and closed, which mailbox sends its emails, which accounting system it is connected to, and what its collection stages are called. A change here alters how every LATER document, email or screen behaves, so it belongs to a person, normally an organisation admin. This chapter tells an agent, for each Settings screen: what it controls, what it changes downstream, who may change it, and whether PAX Console may propose the change. It also describes the two self-service portals (the employee portal and the collector portal).

The rules on roles, scope and sign-in-as live in chapter 61; this chapter only says where the screens are and links there. Screen shapes (drawers, list pages) are in chapter 74.

**When talking to a user, use the screen's own words** ("Settings → Transaction Numbers", "First month of fiscal year"). Routes and field names below in backticks are for the agent only; never show them to the user.

## Vocabulary
- **Settings hub**: the page reached from the gear icon in the top bar → "Settings" (`/settings`, `components/config-menu.tsx`). It groups cards under Organisation, Accounting, Connections and Workspace.
- **Organisation admin**: built-in role Admin (`company_admin`) or a super admin (`super_admin`). Most Settings writes check exactly these two (chapter 61 for roles).
- **Org settings record**: the organisation row (`organisations`) that holds currency, multi-currency, fiscal year start, date format, logo, display name, company details, collection stages and several switches. Read and written through `/api/org/settings`.
- **Series**: one document number sequence per document type (prefix, next number, digits), stored in `document_sequences`.
- **Stage key / stage label**: a collection stage has an immutable internal key and a renameable label; invoices store the LABEL (see Collection Stages).

## How it works

### 0. Who can open Settings at all
- Settings pages are not owned by any module, so they are not hidden by module gating; the sidebar treats `/settings` as "no module" chrome (`components/sidebar.tsx`, `lib/modules.ts` has no `/settings` rule).
- A Collector (`rep`) login is redirected to the collector portal for every page, so it never sees Settings; a Timesheet-only (`employee`) login is redirected to the employee portal (`middleware.ts`).
- Anyone else may OPEN the Settings pages and read most values. Each write route checks the role itself (listed per screen below). Several screens also hide their edit controls from non-admins, but hiding is display only; the route's check is the control.
- While signed in as another user, every write is refused (chapter 61, `middleware.ts`).

### 1. Settings hub (`/settings`)
Shows the signed-in user's name, email and role, then one card per screen with a live badge: connected accounting system and company name, connected mailbox ("Gmail · …", "Microsoft · …", "SMTP · …" or "Not configured"), number of AI assistants connected, home currency (and "multi-currency"), fiscal year start month, and whether Reporting is enabled. It changes nothing itself. (`app/(app)/settings/page.tsx`)

### 2. Company (`/settings/company`)
Sections (admins see the editable ones; everyone sees "Your profile"):
- **Organisation branding**: logo (upload, or paste an `https://` address) and a display name (at most 100 characters). Downstream: the logo and name show in the app shell and on printed and emailed documents such as the customer statement. A logo must be an `https://` address of at most 2,048 characters or an uploaded image (stored inline, capped in size); anything else is refused. (`app/api/org/settings/route.ts`)
- **Document details**: registered address, phone, email, website, tax registration number, company registration number, GLN (13 digits, check digit verified), GS1 Company Prefix and SSCC extension digit (0–9), bank details (bank, branch, account name, account number, IBAN, SWIFT/BIC), document terms, document footer and accent colour. Downstream: printed on invoices, quotes and purchase orders; blank fields are left off the document. The country code is derived from the country name only when the name maps exactly; an invalid ISO code or GLN is refused rather than stored. The GS1 prefix is what numbers the organisation's pallet labels (chapter 43). Each field has a maximum length. (`app/api/org/settings/route.ts`, `app/(app)/settings/company/page.tsx`)
- **Date format**: one of `DD MMM YYYY`, `DD/MM/YYYY`, `MM/DD/YYYY`, `YYYY-MM-DD`, `MMM DD, YYYY`; anything else is refused. (`app/api/org/settings/route.ts`)
- **Customer portal**: "Show payment history" (customers see their paid invoices on the portal) and the pay-online switch (a "Pay now" button in reminder emails, invoice PDFs and the portal, only ever shown when QuickBooks Payments is on for the company; chapter 21). (`app/(app)/settings/company/page.tsx`)
- Who may change: organisation admins only; others get "Admins only". (`app/api/org/settings/route.ts`)

### 3. Team (`/settings/team`)
Users, regions and countries. Full rules are in chapter 61; summary of what the screen does:
- **Users**: add a user (name, email, a password of at least 8 characters set by the admin, a built-in role or a custom role, optional manager). An email that already exists elsewhere is attached to this organisation instead of creating a second account; an inactive shell account is reactivated. Change a role, Activate / Deactivate, Reset password (email a one-hour reset link, or set a new password directly), Delete, and "Sign in as" (read-only, see chapter 61). (`app/api/org/users/route.ts`, `app/api/org/users/reset-password/route.ts`)
- Downstream: every user gets a person record for timesheets (chapter 61). Deactivating also deactivates the person record and blocks the login on its next request. **Delete removes the user's account and ALL its memberships, not just this organisation's**, and removes a linked collector record. (`app/api/org/users/route.ts`)
- Refused: changing your own role; deleting yourself; deleting a super admin; demoting, deactivating or deleting the last active admin. (`app/api/org/users/route.ts`, `lib/roles.ts`)
- **Regions** and **Countries**: the organisation's own lists used to group customers and collectors; each country can carry an ISO code (shown amber when empty). Add/remove and ISO edits are admins only. (`app/api/regions/route.ts`, `app/api/countries/route.ts`)
- Who may change: organisation admins (and platform admins) for users; admins for regions and countries.

### 4. Roles (`/settings/roles`)
Custom roles: a base type, per-module access (none / view / edit) and a people scope. Admins only. All rules (no custom admin base, a held role cannot be deleted, editing re-syncs holders) are in chapter 61. (`app/api/org/roles/`)

### 5. Billing (`/settings/billing`)
The organisation's own subscription to Prime Accountax (plan, invoices, payment method). Covered in chapter 71. Billing routes are never reachable by AI. (`lib/mcp/policy.ts`)

### 6. Chart of Accounts / accounting setup (`/settings/accounting`)
One screen with tabs: Chart of Accounts, Products & Services, Tax Rates, Classes, Locations, Cost Centres, Custom Fields (and Other Dimensions when present). Records synced from QuickBooks or Xero are read-only here (a synced account's parent may still be set); records created here are native. "Add starter chart" adds a standard chart of accounts. The same lists are reached from the Accounting sidebar's Setup group. `/settings/accounting/journal` is the manual journal list. Rules for accounts, tax and dimensions are in chapters 10, 12 and 42. (`app/(app)/settings/accounting/_lists.tsx`)

### 7. Currency (`/settings/currency`)
- **Home currency**: the currency the ledger and statements are kept in. Must be one of the supported codes.
- **Enable multi-currency**: allows currencies on customers and suppliers and foreign-currency documents with an exchange rate.
- **Once multi-currency is on, the home currency cannot be changed** (refused by the server), because every stored exchange rate is relative to it. The screen asks for confirmation before switching it on. (`app/api/org/settings/route.ts`, `components/currency-settings.tsx`)
- **There is no exchange-rate table to maintain.** A rate is entered on each foreign-currency document (chapter 12). (verified by absence of an exchange-rate table or route)
- Who may change: organisation admins only. (`app/api/org/settings/route.ts`)

### 8. Financial Year (`/settings/financial-year`)
- **First month of fiscal year** (1–12; saved as soon as it is picked). Downstream: fiscal-year report presets such as "This fiscal year to date" and "Last fiscal year" (chapter 13). (`components/financial-year-settings.tsx`, `app/api/org/settings/route.ts`)
- **Close a financial period**: posts a closing entry that moves the period's net profit or loss to Retained Earnings and locks every entry on or before the date. **Reopen** reverses that closing entry and unlocks it. Lock rules are in chapter 12. (`components/financial-year-settings.tsx`, `app/api/period-close/route.ts`)
- Who may change: organisation admins only (both the month and close/reopen). (`app/api/org/settings/route.ts`, `app/api/period-close/route.ts`)

### 9. Transaction Numbers (`/settings/numbering`)
- One row per document type: Prefix (at most 16 characters), Next no. (1 to 100,000,000), Digits (0–12), and a "Next looks like" preview. Each row is saved on its own. (`app/api/numbering/route.ts`, `components/numbering-settings.tsx`)
- Downstream: the NEXT document of that type gets the new prefix and number; existing documents keep their numbers. Lot codes, manufacturing orders, job work, stock transfers, reconciliations and timesheet postings each have their own series here too. (`lib/accounting/numbering.ts`)
- If a user types a higher number on a form, the series jumps past it automatically. (`lib/accounting/numbering.ts`)
- **Nothing stops Next no. being set back to a number already used**, and document numbers are not unique (chapter 10), so lowering it produces duplicate numbers. (`app/api/numbering/route.ts`)
- Who may change: organisation admins only. (`app/api/numbering/route.ts`)

### 10. Integrations (`/settings/integrations` and `/settings/integrations/reconcile`)
- **QuickBooks Online** and **Xero**: Connect (opens the provider's sign-in in the browser), Disconnect (revokes the token at the provider, then removes it locally, and records an audit event), Sync and Full Sync. Admins additionally see Data points, Backfill payment dates, Verify QBO data, Verify receivables, and webhook health. (`app/(app)/settings/integrations/page.tsx`, `app/api/qbo/disconnect/route.ts`, `app/api/xero/disconnect/route.ts`)
- **Sage Intacct**: credential-based (company ID, user ID, password, optional entity), tested before being stored encrypted; the card reads "Coming soon" when not connected. (`app/api/sage/connect/route.ts`, `app/(app)/settings/integrations/page.tsx`)
- **Data tools** (admin): mark customers and projects Inactive when they have no open receivables; correct invoices with a zero open balance to Paid.
- **Reconcile** (`/settings/integrations/reconcile`): compares the synced receivables with the provider's own report. Read only.
- Downstream: connecting makes the provider the book of record (chapter 22): synced records become read-only here, and native document posting is the wrong path for that organisation.
- **Who may change: any member allowed to write, not only admins.** Connect, Disconnect and Sync routes do not check for an admin role; only the extra admin buttons are hidden in the screen. (`app/api/qbo/route.ts`, `app/api/qbo/disconnect/route.ts`, `app/api/xero/disconnect/route.ts`, `app/api/sage/connect/route.ts`, `app/api/sage/disconnect/route.ts`)

### 11. Reporting (`/settings/reporting`)
Switches on the Reporting workspace: live Profit & Loss, Balance Sheet, Cash Flow, Trial Balance, receivables and payables ageing (plus Executive Summary and Bank Summary for Xero) read straight from the connected QuickBooks or Xero. The screen only lets it be switched on when an integration is connected; the server does not check that. Admins only. (`app/(app)/settings/reporting/page.tsx`, `app/api/org/settings/route.ts`)

### 12. Email (`/settings/email`; `/settings/notifications` redirects here)
- **Mailbox**: Gmail, Microsoft or SMTP. The connected mailbox belongs to the ORGANISATION, not a person: one per provider, and a new sign-in replaces it. Outgoing mail uses Gmail first if connected, then Microsoft, then SMTP; with none, sending fails. (`app/api/gmail/callback/route.ts`, `lib/mailer.ts`)
- SMTP password and username are stored encrypted and never returned to the screen. (`app/api/org/smtp/route.ts`)
- **Email Defaults**: "Default CC on every email" with a CC address. (`app/api/org/email-settings/route.ts`)
- A "check inbox" action pulls customer replies into the app (chapter 21).
- Who may change: SMTP, email defaults and Disconnect are admins only. **Starting a Gmail or Microsoft sign-in has no admin check**, so any member can replace the organisation's mailbox. (`app/api/org/smtp/route.ts`, `app/api/org/email-settings/route.ts`, `app/api/gmail/route.ts`, `app/api/gmail/disconnect/route.ts`, `app/api/microsoft/disconnect/route.ts`)
- **Email templates are not on this screen**: they are under Receivables → Automations → Email Templates. One template per stage (and escalation type). The template routes check no admin role. (`app/(app)/automations/page.tsx`, `app/api/email-templates/route.ts`)

### 13. AI connections (`/settings/ai-connections`)
- Shows the connection address and setup steps for Claude, Claude Code and ChatGPT, and lists the signed-in user's OWN connected assistants with Disconnect. Each user sees and disconnects only their own. (`app/(app)/settings/ai-connections/page.tsx`, `app/api/mcp/connections/route.ts`)
- Organisation switches "Allow AI changes" and "Allow AI deletes" (deletes need changes on). They bind every AI change, not only QuickBooks. Admins only; refused from an AI connection itself, from another site, and while signed in as someone else. (`components/ai-switches.tsx`, `app/api/mcp/settings/route.ts`)
- PAX Console's own controls (allowed providers, proposals, email and QuickBooks switches, data notice) are in the PAX Console screen, not here (chapter 72).

### 14. Collection Stages (`/settings/stages`)
- Rename, recolour (fixed palette), show/hide, add and delete the stages that are the Collections Board's columns. Exactly one stage must be Default and exactly one Closed. Admins only. (`app/api/org/settings/route.ts`, `app/(app)/settings/stages/page.tsx`)
- **Keys are immutable; labels are what invoices store.** Renaming a stage relabels every invoice that had the old label. (`app/api/org/settings/route.ts`)
- New, Committed (key `Promised`), Disputed and Closed are mandatory: if missing they are put back automatically; Retention is also always added. (`lib/stages.ts`)
- The screen refuses to hide a stage with active invoices, to delete the Default or Closed stage, or to rename/hide/delete a mandatory stage. (`app/(app)/settings/stages/page.tsx`)
- Colour on the Board means exception; see chapter 20.

### 15. Appearance (`/settings/appearance`)
Dark, Light or System. **Saved per browser only**, not per user or organisation, and does not affect customer-facing pages or emails. Anyone can change it. (`app/(app)/settings/appearance/page.tsx`)

### 16. Settings that live outside Settings
- Approval thresholds: in the Approvals screen, admins only (`app/api/settings/approval-thresholds/route.ts`; chapter 30).
- Posting groups and account roles: chapter 42.
- Payroll settings, designations, timesheet types, holiday calendars, leave balances: Resources Setup, admins only (chapter 60).
- Modules an organisation has: set by platform staff in the admin portal, never by the organisation (chapters 70, 71).
- Document number series, tax codes and dimensions: above and chapter 12.

### 17. Whether PAX Console may change a setting
PAX Console only PROPOSES changes, and a person clicks Apply (chapter 72). It refuses to propose, with "a person sets this in the app", anything matching: organisation settings, users and roles (`/api/org/…`), any route named "…settings", approval thresholds, period close, posting groups, the starter chart, email templates and stages. Integration connect and disconnect, mailbox credentials, user and role management, sign-in-as, billing and the AI switches are refused to AI connections outright. (`lib/pax/policy.ts` `NOT_PROPOSABLE`, `lib/mcp/policy.ts`)

Document number series, regions, countries and starting a QuickBooks, Xero or Sage sync are also refused (added 2026-12-16 after this chapter found them proposable). (`lib/pax/policy.ts`)

## The self-service portals

### Employee portal (`/my-time/*`)
For Timesheet-only (`employee`) logins, which land on `/my-time/dashboard` and are redirected there from any other page (`middleware.ts`). A separate, minimal frame (organisation name, person name and designation, sign out) with the SAME Resources menu as the main app, mapped to the portal's own pages and showing only links the person may use (`app/(portal)/my-time/layout.tsx`, `lib/resources/nav.ts`):
- **Dashboard** (`/my-time/dashboard`): own recent timesheets, leave balance, what needs attention, planned and logged hours.
- **My Timesheet** (`/my-time`): own weekly timesheet lines, submit, recall, copy week.
- **Notifications** (`/my-time/notifications`): own events and company announcements, with unread count.
- **My Details** (`/my-time/details`): own personal, emergency and bank details; employment fields are locked; secret numbers show last four only.
- **My Reports** (`/my-time/reports`).
- **Approvals** (`/my-time/approvals`) and **Team Reports** (`/my-time/team`): only shown to someone who may approve or see a team (manager, project lead, wider scope).
Every API it calls is under the self-service area and takes the person from the session, never from the request. Rules: chapter 60 (timesheets, approval, reports) and chapter 61 (scope, details, notifications).

### Collector portal (`/rep-portal`, `/rep-portal/escalations`)
For Collector (`rep`) logins, which are redirected here from every other page; other roles are sent away from it (`middleware.ts`). It shows the collector's own receivables book: totals and ageing, invoices by customer or project with promise, dispute, stage and note actions, invoice PDF download, customer responses, and "My Escalations" (invoices escalated to them). Scope: a collector sees invoices whose project (or, with no project, customer) is assigned to them; the `ed`/`rd` tiers also see their direct reports'. A user with no collector record sees everything. (`app/(rep-portal)/rep-portal/page.tsx`, `app/(rep-portal)/rep-portal/escalations/page.tsx`) Server-side scope rules: chapter 20.

## Rules the system enforces
- Org settings, number series, period close, regions, countries, SMTP, email defaults and AI switches are writable by organisation admins only (`app/api/org/settings/route.ts`, `app/api/numbering/route.ts`, `app/api/period-close/route.ts`, `app/api/regions/route.ts`, `app/api/countries/route.ts`, `app/api/org/smtp/route.ts`, `app/api/org/email-settings/route.ts`, `app/api/mcp/settings/route.ts`).
- The home currency cannot change once multi-currency is on (`app/api/org/settings/route.ts`).
- Exactly one Default and one Closed stage; colours from a fixed palette; renaming a stage relabels its invoices (`app/api/org/settings/route.ts`).
- Mandatory stages are always restored (`lib/stages.ts`).
- Date format, currency, fiscal month, logo, GLN, country code and GS1 prefix are validated and refused, never stored as typed (`app/api/org/settings/route.ts`).
- Prefix ≤ 16 characters, next number ≥ 1, digits 0–12 (`app/api/numbering/route.ts`).
- The organisation always keeps one active admin; nobody changes their own role or deletes themselves (`app/api/org/users/route.ts`).
- Collector and Timesheet-only logins never reach Settings (`middleware.ts`).
- Settings routes are refused to PAX Console proposals and AI connections as listed above (`lib/pax/policy.ts`, `lib/mcp/policy.ts`).

## What it reads and writes
`organisations`, `document_sequences`, `users`, `user_organisations`, `org_roles`, `regions`, `countries`, `org_smtp_settings`, `org_email_settings`, `oauth_connections`, `qbo_tokens`, `xero_tokens`, `sage_intacct_credentials`, `mcp_tokens`, `period_closes`, `email_templates`, `invoices` (stage relabel), `audit_events`. See `docs/bible/generated/schema.md`.

## Screens and routes
Screens: `/settings`, `/settings/company`, `/settings/team`, `/settings/roles`, `/settings/billing`, `/settings/accounting`, `/settings/accounting/journal`, `/settings/currency`, `/settings/financial-year`, `/settings/numbering`, `/settings/integrations`, `/settings/integrations/reconcile`, `/settings/reporting`, `/settings/email`, `/settings/notifications` (redirect), `/settings/ai-connections`, `/settings/stages`, `/settings/appearance`; portals `/my-time/*`, `/rep-portal`, `/rep-portal/escalations`.
Routes: `/api/org/settings`, `/api/org/users`, `/api/org/users/reset-password`, `/api/org/roles`, `/api/org/impersonate`, `/api/org/smtp`, `/api/org/email-settings`, `/api/numbering`, `/api/period-close`, `/api/regions`, `/api/countries`, `/api/gmail`, `/api/microsoft`, `/api/qbo`, `/api/xero`, `/api/sage/*`, `/api/mcp/settings`, `/api/mcp/connections`, `/api/email-templates`. Exact list: `docs/bible/generated/routes.md`.

## Ask the user when…
- They ask to change any setting: tell them the screen and the field in the screen's words; do not try a route. Confirm they are an admin if the screen needs one.
- They want to switch on multi-currency: warn that the home currency then becomes permanent, and confirm the home currency is right first.
- They want to lower a document series' next number: warn it can produce duplicate document numbers.
- They want to rename a collection stage: say every invoice on that stage moves to the new name, and that automatic reminder templates are matched by stage name (ask them to check Automations afterwards).
- They want to close or reopen a period: confirm the date; closing locks everything on or before it.
- They want to disconnect QuickBooks or Xero, or connect a different mailbox: confirm; it stops syncing or changes who every email comes from.
- "Delete this user": confirm they mean removing the account everywhere, not deactivating; deactivation is usually what is wanted.
- A request concerns appearance for "everyone": explain it is per browser.

## Never do / the system refuses
- Never propose a change to organisation settings, users, roles, stages, templates, period close, approval thresholds or posting groups; PAX Console refuses them.
- Never propose number-series, region, country or sync changes; the proposal check refuses them, and they are set-up a person owns.
- Never ask for, repeat or store a mailbox, SMTP or Sage password, an API key or bank details.
- Never tell a user the home currency can be changed after multi-currency is on.
- Never invent an exchange-rate table or a settings screen that is not listed here.
- Never connect, disconnect or start an integration sign-in; those routes are refused to AI.

## Known gaps, not built
- QuickBooks, Xero and Sage connect, disconnect and sync have no admin check on the server (`app/api/qbo/disconnect/route.ts` and siblings).
- Any member can replace the organisation's Gmail or Microsoft mailbox by signing in (`app/api/gmail/route.ts`, `app/api/gmail/callback/route.ts`).
- Email templates have no admin check (`app/api/email-templates/route.ts`).
- Number series can be set to an already-used number; nothing warns (`app/api/numbering/route.ts`).
- Renaming a stage relabels invoices but not email templates or saved filters that name the old label; whether reminders keep matching was not verified end to end (`app/api/org/settings/route.ts`, `lib/email-template.ts`).
- Multi-currency can be switched OFF again by the same switch; what that does to existing foreign-currency records was not verified (`components/currency-settings.tsx`).
- The mandatory-stage rules (no rename/hide/delete) are enforced by the screen only; the server only re-adds a missing mandatory stage (`lib/stages.ts`, `app/api/org/settings/route.ts`).
- The Reporting switch can be turned on through the route with nothing connected (`app/api/org/settings/route.ts`).
- The customer/project "classification level" setting exists in the record but no Settings screen edits it (verified by absence in `app/(app)/settings/`).
- Deleting a user deletes the account and all its organisation memberships (`app/api/org/users/route.ts`).
- Not clicked through in a browser in this pass; Sage's connect flow was not traced beyond the route.

## Discrepancies
- The Settings hub's Team card says "portal logins and classification"; the Team screen has no classification control (`app/(app)/settings/page.tsx`, `app/(app)/settings/team/page.tsx`).
- The Team screen's role legend says Full Access "can do everything except create or delete users", but integration connect/disconnect and email templates are also open to it, while most other settings are admin-only (`app/(app)/settings/team/page.tsx`).
- `/settings/notifications` is not a notifications screen; it redirects to Email (`app/(app)/settings/notifications/page.tsx`).
- CLAUDE.md describes "Real 1:1 collection emails send from the admin's own connected mailbox"; in code the mailbox is one per organisation and the latest person to sign in replaces it (`app/api/gmail/callback/route.ts`).
