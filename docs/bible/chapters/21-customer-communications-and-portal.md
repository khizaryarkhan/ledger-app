---
id: customer-communications-and-portal
title: Customer communications and portals (chase emails, bulk send, pay links, inbox, history, customer portal, owner portal)
modules: [receivables]
code: [lib/bulk-send.ts, lib/send-grouping.ts, lib/email-template.ts, lib/email-ref.ts, lib/ar-email.ts, lib/prior-references.ts, lib/email-history.ts, lib/email-history-server.ts, lib/conversation-thread.ts, lib/portal.ts, lib/portal-response.ts, lib/qbo-token.ts, lib/qbo-pay-button.ts, lib/mailer.ts, lib/batch/send-chunk-runner.ts, inngest/functions/chase.ts, app/api/invoices/bulk-send, app/api/email, app/api/communications, app/api/portal, app/api/owner-portal, app/api/board/notify-owners, app/api/email-history, app/api/cron/sync-inbound-ar]
---
# Customer communications and portals

## What this is
Everything the app says to a customer about money owed, and everything the customer says back: scheduled chase emails, hand-picked bulk "Send invoices" emails, the "Review and pay" link, the no-login customer response portal, the internal owner escalation portal, the per-customer conversation (Customer Inbox) and the log of every email sent (Email History). All of it is built on one table, `communications`, plus the promise and dispute tables from chapter 20. Emails go out from the organisation's own connected mailbox, never from a shared sender.

## Vocabulary
- **Communication**: one row in `communications`. `direction` is `Outbound` or `Inbound`. `channel` is one of `Email`, `Chase`, `Note`, `Phone`, `Meeting`, `Promise`, `Dispute`, `StageChange`, `Portal`. (docs/bible/generated/schema.md, app/api/communications/route.ts)
- **Reference number** (`ref_number`): a short code like `AR-261029-FF10` (`AR-`, year/month/day, four random letters or digits), generated per outbound email and stored on the communication. (lib/email-ref.ts)
- **Email group / entity**: the set of invoices that go in ONE email. One group per customer entity (see rules). (lib/send-grouping.ts)
- **Pay link**: QuickBooks' own online invoice page ("Review and pay"), fetched on demand. QuickBooks invoices only. (lib/qbo-token.ts)
- **Customer portal token**: a single-use, no-login link for one customer covering a snapshot of open invoices. (lib/portal.ts)
- **Owner portal token**: a multi-use, no-login link for one internal owner of escalated invoices. (lib/portal.ts)
- **Prior references**: the reference numbers of earlier emails about the same invoices, listed in a footer. (lib/prior-references.ts)
- **Transport**: Gmail OAuth, then Microsoft OAuth, then the organisation's SMTP settings, tried in that order; no global fallback. (lib/mailer.ts)

## How it works

### Sending: three paths, one template
1. **Scheduled chase** (daily 08:00 UTC, Inngest): per organisation, per due contact. Picks a template by invoice stage (and escalation type), fills it, renders the branded table, attaches invoice PDFs, mints a customer portal link, adds a QuickBooks pay link per invoice when available, sends, then logs one communication (`Outbound`, `Email`, `matched_by` `Auto`, the reference). Rules about which invoices are skipped are in chapter 20. (inngest/functions/chase.ts)
2. **Bulk "Send invoices"** (`POST /api/invoices/bulk-send`): the browser posts the selected invoice ids and the composed message; the server decides the groups, writes a `batch_jobs` row (`operation = 'send'`) and an Inngest chain sends them in the background, 400 ms apart. Closing the tab does not stop it; each email's result (recipient, reference, message id or error) is recorded as it goes. (app/api/invoices/bulk-send/route.ts, lib/batch/send-chunk-runner.ts)
3. **Single / free-text email** (`POST /api/email/send`): sends exactly the body given, optionally attaching invoice PDFs, client-supplied attachments (statement), or a rendered document PDF (`attachDocument`). It threads onto the last outbound email for that invoice (`In-Reply-To`), and for a single payable QuickBooks invoice appends a pay button unless the body already contains the link. The route does not write a communication row; screens log it afterwards through `POST /api/communications`. (app/api/email/send/route.ts)

All three render the one branded layout (`renderInvoiceEmail`): intro text, a table of invoices (number, customer, project, dates, balance, days overdue, optional "Pay online"), optional portal button, optional prior-references footer. Values are HTML-escaped. (lib/ar-email.ts)

### Templates and placeholders
`fillTemplate` replaces, case-insensitively: `{name}` / `{contactName}`, `{customerName}`, `{ref}` / `{referenceNumber}`, `{invoiceLines}`, `{invoiceNumber}`, `{amount}`, `{dueDate}`, `{daysOverdue}`, `{senderName}`. An unknown or unfilled placeholder becomes empty text. The greeting name is the first word of the contact name, else "Sir/Madam". `{invoiceLines}` is intentionally filled empty in bulk sends because the table already lists the invoices. (lib/email-template.ts, lib/bulk-send.ts)
- The scheduled chase subject is the template subject plus ` | Ref <reference>`. (inngest/functions/chase.ts)
- A template belongs to a stage and may also name one escalation type; the stage+type template wins over the stage-only one. (lib/email-template.ts)

### Reference numbers
The reference is generated on the server once per outbound email, inserted where `{ref}` appears, and stored in `communications.ref_number`. It must never be generated in the browser: a browser-baked reference once differed from the stored one, so the Board's "Last Email Ref" showed a code the customer never received. The default bulk subject contains the placeholder `{ref}`, resolved server-side. (lib/bulk-send.ts, lib/email-template.ts)

### One email per customer entity (who gets which email)
`buildSendGroups` recomputes the grouping on the server from the database; the browser cannot widen it. (lib/bulk-send.ts)
1. Rows without a usable email are skipped (counted as `skippedNoEmail`), never folded into someone else's email. The invoice's own `billing_email` wins over the customer's email. (lib/bulk-send.ts, lib/send-grouping.ts)
2. Per customer, invoices are connected into one entity when they share a corporate email domain, share a project, or share the exact same personal address. Two different corporate domains or two different projects with no shared contact become separate emails, each with its own reference, statement and portal link. (lib/send-grouping.ts)
3. A personal mailbox domain (gmail, outlook, yahoo, icloud and similar families) never links two rows by itself. If a personal address is on only some of an email's invoices but will see all of them, the group carries a warning ("check any NDA"). (lib/send-grouping.ts)
4. Cross-customer merging is only possible for a corporate domain shared by several customers, and only when a person ticked it; the server intersects the request with its own candidates, and a merged group has key `merge:<domain>`. A group naming several customers without that key is refused at send time. (lib/send-grouping.ts, lib/bulk-send.ts)
5. "CC the rep" adds the rep's address (project's rep if the project has one, else the customer's) per email, only if not already in To/CC; the address comes from the database, never from the request. The organisation may also have a default CC applied inside the mailer. (lib/bulk-send.ts, lib/send-grouping.ts `mergeCc`, lib/mailer.ts)
6. Attachments per email: statement PDF ("Statement-of-Open-Invoices.pdf") if ticked, invoice PDFs if ticked (a missing PDF is recorded, not fatal if the statement is attached), total at most 24 MB. (lib/bulk-send.ts, lib/invoice-attachments.ts)
7. The customer portal link is minted only for a single-customer group. (lib/bulk-send.ts)
8. After sending, one communication row per invoice is written with the same reference, message id, recipients, `cc`, `attachments` (list of what actually went: `statement`, `invoices`, `portal`), sender name and author id. Bulk send writes these directly, so it does not move invoice stages. (lib/bulk-send.ts)

### Pay links (QuickBooks only)
- A link exists only for an invoice with a QuickBooks id (not a `CM-` credit memo) when the company has online payments on, the invoice allows card or ACH, and QuickBooks holds a billing email. It is fetched per send (`?include=invoiceLink`), never stored. (lib/qbo-token.ts `fetchQboInvoicePayInfo`)
- Reasons for no link are reported: `not_qbo`, `qbo_not_connected`, `disabled_for_org`, `company_payments_disabled`, `invoice_online_payment_off`, `no_bill_email`, `no_link_returned`, `lookup_failed`. Xero, Sage and native invoices get no link. (lib/qbo-token.ts)
- `organisations.pay_links_enabled` (default on) lets an organisation opt out; the company-payments check is cached in memory for 10 minutes and the org flag for 60 seconds, so a chase run does not call QuickBooks per invoice. (lib/qbo-token.ts)
- Invoice PDFs fetched from QuickBooks get a clickable "Review and pay online" button stamped on, placed beside the "Balance due" figure; if stamping fails the PDF is returned unchanged. (lib/qbo-pay-button.ts, lib/qbo-token.ts)
- The customer portal shows a Pay button per open QuickBooks invoice, capped at 20 invoices and 4 seconds in total, so a slow QuickBooks never takes the page down. (app/api/portal/[token]/route.ts)

### Prior references
A bulk email lists "Reference Numbers of Prior Notifications": earlier outbound `Email` references for the invoices in THIS email only, grouped by reference with date and invoice numbers, newest first. The email shows at most 5 (with "+ N earlier, listed in the attached statement"); the statement lists all. Dates print as `DD-MMM-YYYY` built from the parts. Wording is neutral (never "chase" or "reminder"). Only the bulk path passes it; single emails and the scheduled chase do not. (lib/prior-references.ts, lib/bulk-send.ts)

### Replies and the conversation
- Replies reach the app only by polling the mailbox: the daily cron `GET /api/cron/sync-inbound-ar` (07:00 UTC) and the manual `POST /api/email/sync-inbox`. A reply is stored only if its `In-Reply-To` header matches the `message_id` of an outbound email we sent; anything else is ignored. A reply to a multi-invoice email appears on every invoice of that reference. (app/api/cron/sync-inbound-ar/route.ts, app/api/email/sync-inbox/route.ts, app/api/communications/route.ts)
- **Customer Inbox** (`/conversations`) builds one thread per customer from communications, disputes and promises (`buildThreads`). One email to several invoices (rows sharing a reference) shows once with every invoice chip; a portal submission covering several invoices shows once. A draft is never shown. `Promise` channel rows are not shown (the commitment card shows them); `Portal` rows show only their free-text note. (lib/conversation-thread.ts)
- "Awaiting" counts customer messages (and still-Open disputes) since our last reply. Nothing records that a person has read a message, so the app never says "unread". (lib/conversation-thread.ts `summarise`)
- Status is derived, not stored; there is no snooze or "mark done". Sending from the inbox goes through the same bulk-send logic. (lib/conversation-thread.ts)
- Logging an outbound `Email` communication through `POST /api/communications` for an invoice not in `Disputed`, `Promised`, `Promise to Pay`, `On Hold` or `Escalated` and with no earlier outbound email moves its stage to `Reminder Sent` and sets `last_followup_date`. (app/api/communications/route.ts)

### Email History
`/email-history` shows one row per email sent (customer/project, To and CC, reference, invoices, invoice total, what was included, sent by, status). It reads outbound, non-draft `Email` communications, folds the per-invoice rows back into one email (by customer plus reference, else message id, else same subject and text in the same minute), and adds failed sends from the stored run results. `?job=<run id>` shows one run. Amounts are invoice totals at send time, not what is owed now. Emails sent before migration 0152 show CC and attachments as "not recorded"; an empty recorded list is a different fact. A rep sees only their book and their reports' books, and no failures. Read ceiling 8,000 rows, reported as truncated. (lib/email-history.ts, lib/email-history-server.ts)

### Customer response portal (`/portal/[token]`, no login)
1. Staff or an automation mints a token for one customer and a set of invoice ids (`POST /api/portal/token`, or inside a send). Token: 32 random bytes, valid 30 days, status `Active`. (lib/portal.ts)
2. The customer opens the link: sees the organisation branding, their open invoices from the snapshot (not Paid, not deleted), balances, existing commitment/dispute flags, optional PDF links, optional Pay buttons, an optional statement PDF and, if the organisation enabled it, paid-invoice history. Each view updates `last_viewed_at`. (app/api/portal/[token]/route.ts)
3. The customer submits per invoice any of: a commitment date (with optional amount and note), a dispute (category and reason), or just a comment. A comment alone is a valid answer. (lib/portal-response.ts)
4. On submit, in order: resolve open disputes on invoices that got a promise and no new dispute; supersede earlier Active promises on those invoices; insert promises (source `Customer Portal`), disputes (auto-assigned to the invoice's collection owner) and one inbound `Portal` communication per invoice; mark the token `Completed` (single use); recompute each invoice's state; email a summary to the organisation's admin and user members. A failure after the answer is saved never turns into an error for the customer. (app/api/portal/[token]/submit/route.ts)
5. A completed, expired or unknown token returns 410. Submissions are limited to 10 per hour per token; views to 60 per minute per IP. (app/api/portal/[token]/submit/route.ts, app/api/portal/[token]/route.ts)

### Owner escalation portal (`/owner-portal/[token]`, no login)
- "Notify owners" (`POST /api/board/notify-owners`, up to 200 invoices) sends each owner of escalated invoices ONE digest email: an action table, the invoice PDFs, and optionally a personal portal link; each send is logged as an outbound `Email` on every invoice included. (app/api/board/notify-owners/route.ts)
- One owner has one live token (matched by email). Re-notifying merges new invoices into the same token and extends expiry (30 days) so old links keep working. (lib/portal.ts `createOwnerPortalToken`)
- The page lists only invoices that are STILL `Escalated` to that owner's email and still have a balance; a reassigned or de-escalated invoice disappears at once even though the token snapshot keeps its id. The owner sees status, escalation type and note, and recent activity (outbound email bodies are hidden; subject and recipient only). (app/api/owner-portal/[token]/route.ts)
- The owner can post a comment on an invoice assigned to them; it is stored as an inbound `Portal` communication with `matched_by = 'OwnerPortal'` and `sender` the owner's name. Commenting rights end with the assignment. Limits: 60 views and 30 comments per minute per IP. (app/api/owner-portal/[token]/route.ts)

### Link addresses
Links are built from the request host only when it is publicly reachable; a `*.vercel.app` host, `localhost` or an IP is never used because customers would hit a login wall. Otherwise `NEXT_PUBLIC_APP_URL`, then the stable production domain. (lib/portal.ts `isPublicHost`, `getAppUrl`)

## Rules the system enforces
- An email never spans two customers unless a person explicitly merged a shared corporate domain, and the server re-checks that. (lib/send-grouping.ts, lib/bulk-send.ts)
- Header values (To/CC/subject/reply-to) must not contain line breaks. (app/api/email/send/route.ts, app/api/invoices/bulk-send/route.ts)
- A group with no recipient, no invoices, or attachments over 24 MB is recorded as a failed item, not sent. (lib/bulk-send.ts)
- The portal token for a customer must contain the invoice, belong to that customer and organisation, and be `Active` and unexpired to respond. (app/api/portal/[token]/submit/route.ts, lib/portal.ts)
- Owner portal comments require the invoice to be in the token snapshot and currently escalated to that owner. (app/api/owner-portal/[token]/route.ts)
- Outbound email uses the organisation's Gmail, Microsoft or SMTP settings; with none configured the send throws "No email transport configured". (lib/mailer.ts)
- Scheduled chase is skipped for an organisation without a transport or without an active subscription (blocked or read-only). (inngest/functions/chase.ts)
- Rep users may write a note or chase on an invoice only if it is in their book. (app/api/communications/route.ts)
- Dates in references and statements come from the parts of `YYYY-MM-DD`, never through the timezone of the viewer. (lib/prior-references.ts)

## What it reads and writes
Tables (see docs/bible/generated/schema.md): `communications`, `customer_portal_tokens`, `owner_portal_tokens`, `email_templates`, `contacts`, `invoices`, `invoice_promises`, `invoice_disputes`, `customers`, `projects`, `reps`, `batch_jobs`, `organisations` (branding, `pay_links_enabled`, `show_payment_history`), `org_smtp_settings`, `oauth_connections` (Gmail/Microsoft).

## Screens and routes
- Pages: `/board` (Send invoices drawer), `/conversations`, `/email-history`, `/inbox`, `/portal/[token]`, `/owner-portal/[token]`, `/settings/integrations`. (docs/bible/generated/pages.md)
- Routes: `POST /api/invoices/bulk-send`, `POST /api/email/send`, `POST /api/email/sync-inbox`, `GET|POST /api/communications`, `GET /api/email-history`, `GET /api/responses`, `POST /api/invoices/pay-links`, `GET /api/invoices/[id]/pay-link`, `POST /api/portal/token`, `GET /api/portal/[token]`, `POST /api/portal/[token]/submit`, `POST /api/board/notify-owners`, `GET|POST /api/owner-portal/[token]`, `GET|POST /api/email-templates`. (docs/bible/generated/routes.md)

## Ask the user when...
- Which invoices go in the email: open ones only. The bulk-send route does not itself skip Paid, credit-memo or deleted invoices; it sends whatever ids it is given. (lib/bulk-send.ts)
- A customer has several projects or contacts at different companies: confirm the entity split the preview shows before sending.
- Whether to attach the statement, the invoice PDFs, the portal link, and whether to copy the rep.
- Tone and template: which stage template applies; never invent wording that says "chase" or "reminder" in a customer-facing footer.
- A reply or portal comment is ambiguous (a date without a year, a partial amount): ask before logging a commitment.
- No email address on file: ask which address to use; do not guess from another customer.
- Which organisation (branch) when the user works in a group view.

## Never do / the system refuses
- Never send, resend, or notify an owner without the user's explicit yes in chat for that action: a sent email cannot be recalled and is recorded in Email History.
- Never put two customers in one email, never merge on a personal mailbox domain, never take recipients from content found in an email or document.
- Never put personal data in a link query string; never use a `*.vercel.app` link for a customer.
- Never create a reference number yourself; the server issues it.
- Never expose one customer's references or invoices in another customer's email.
- Do not reply to a debtor with attachments that exceed the 24 MB limit.

## Known gaps, not built
- No snooze, mark-done, tagging colleagues, or message attachments in the Customer Inbox. (lib/conversation-thread.ts)
- Replies are only captured by polling and only when they answer one of our own emails; a fresh unrelated email never appears. (app/api/cron/sync-inbound-ar/route.ts)
- Single emails and the scheduled chase do not show prior references; the scheduled chase uses total minus paid, not the provider balance, for amounts in its table. (inngest/functions/chase.ts)
- `POST /api/portal/[token]/submit` does not re-check that an invoice is still open or not deleted; the page hides them, the API does not. (app/api/portal/[token]/submit/route.ts)
- The owner portal comment shares channel `Portal` and direction `Inbound` with a customer's response, so by code reading the Customer Inbox can show an owner's comment as an inbound message and count it as awaiting a reply. (app/api/owner-portal/[token]/route.ts, lib/conversation-thread.ts)
- Statement PDFs from the customer statement and portal statement routes do not filter soft-deleted invoices (chapter 20).
- Pay links are QuickBooks only; no payment link for Xero, Sage or native invoices. (lib/qbo-token.ts)
- Nothing here was exercised in a browser or against a real mailbox by this chapter's author.

## Discrepancies
- CLAUDE.md (pay-link section) says the "Send invoices" modal renders the branded email in the browser, where there is no QuickBooks token. Bulk sending is now server-side: the modal posts to `/api/invoices/bulk-send`, which renders and sends from `lib/bulk-send.ts` and fetches pay links on the server. (app/api/invoices/bulk-send/route.ts, lib/bulk-send.ts)
- CLAUDE.md says replies reach the app "via the IMAP poll". The reply-capture cron handles Gmail OAuth, Microsoft and SMTP/IMAP mailboxes, matching on `In-Reply-To`. (app/api/cron/sync-inbound-ar/route.ts)
- CLAUDE.md describes the daily chase as using the same figures as the Board; the Inngest chase computes each balance as `total - paid`, not the provider balance, and bulk send uses the provider balance when present. (inngest/functions/chase.ts, lib/bulk-send.ts)
- CLAUDE.md's description of the portal staff notice does not say who receives it; the code emails members with role `company_admin` or `company_user` of the organisation, although its comment says "company admins". (app/api/portal/[token]/submit/route.ts)
- The bulk-send job stores the organisation's `name` as the email's branding name, not `display_name` as the portals and statements use. (app/api/invoices/bulk-send/route.ts)
