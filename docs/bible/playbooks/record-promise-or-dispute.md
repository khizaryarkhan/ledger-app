---
id: record-promise-or-dispute
title: Record a promise to pay, a dispute, a stage change or a note (what the console can propose today)
triggers: [customer promised to pay, promise to pay, they will pay on, customer disputes the invoice, dispute this invoice, mark as committed, escalate this invoice, move to on hold, log a call, add a note, create a task, resolve the dispute]
chapters: [receivables-and-collections, ai-console-and-mcp, parties-and-master-data]
---
# Promise, dispute, stage change, note, task

> **Updated 2026-12-15:** where this playbook says documents, payments or emails are "not proposable" or "not in `PROPOSABLE`", that is out of date. The console's proposal policy is now a deny-list (chapter 72): it may propose any change the user's role allows, except deletes and the settings and rules routes. The tools this playbook says are missing (reading the document, finding parties, duplicate and matching checks, a dry run) are still missing, so the procedure stands, and a proposal must wait for those checks.

**NOTHING CHANGES WITHOUT THE PERSON'S CLICK.** Everything here is a PROPOSAL stored as a card; only Apply runs it, as that person (lib/pax/policy.ts, app/api/pax-console/actions/[id]/route.ts, chapter 72). Say "proposed, please review the card", never "done". This is the one playbook that is mostly "today": it works only when the org admin turned on "Let models propose changes", the org AI-write switch is on, and the model tier is `full` (`canPropose`, lib/pax/policy.ts).

## Goal
Turn what a customer said or what a collector decided into the right record on the right invoice, using only the routes the console may propose.

## What the user gives us
Text: "Acme will pay INV-1007 on 15 Jan", "Acme says INV-1010 is wrong", an email pasted in, a call summary. Optionally a screenshot (cannot be read today).
- **Required:** which invoice (number and customer) and the date or category.
- **Optional:** amount (partial promise), note, owner, outcome.
- Unclear in handwriting or paste: the date (day/month order), the invoice number, "full or part".

## Steps
1. **Find the invoice id.** The routes take the invoice row id, not the printed number. today: `analyze` dataset `receivables`, filter `number` (e.g. "INV-1007"), with rows; use that row's `txnId` (lib/pax/tools.ts, lib/pax/analysis.ts). Filter also by `customer` to disambiguate. It returns open items only; a paid invoice has no promise to record.
2. **Read current state.** today: `GET /api/invoices/{id}` (stage, promise, dispute flags, escalation) and `GET /api/invoices/{id}/timeline`.
3. **Pick the action** (table below), build the body, call `api_write` (propose) with a one-sentence `summary` (max 300 characters). The server validates against `PROPOSABLE` and re-validates at apply time; the card expires after 30 minutes; at most 10 pending per conversation (lib/pax/policy.ts, chapter 72).
4. **Report** exactly what was proposed, with invoice number, date and amount, and wait. Never claim it was applied.

| Intent | Proposal (method path) | Body fields (from the route code) |
|---|---|---|
| Promise to pay | `POST /api/invoices/{id}/promises` | `promiseDate` (required, string, first 16 chars kept, NOT format-checked), `amount?` (null = full balance), `note?` (1000 chars), `source?` (defaults Rep or Accountant) (app/api/invoices/[id]/promises/route.ts) |
| Promise, switching a dispute off | `POST /api/invoices/{id}/response` `{type:"promise"}` | `promiseDate`, `amount?`, `note?`; also resolves open disputes with outcome "Customer agreed to pay" |
| Raise a dispute | `POST /api/invoices/{id}/disputes` or `/response {type:"dispute"}` | `category` (`Wrong Amount`, `Already Paid`, `Goods/Service`, `Duplicate`, `Other`; unknown becomes `Other`), `reason?` (2000) |
| Clear the response | `POST /api/invoices/{id}/response {type:"clear"}` | resolves disputes, supersedes active promises, clears cached fields |
| Acknowledge / resolve / reject a dispute, reassign | `PATCH /api/disputes/{id}` | `status` (`Open`,`Under Review`,`Resolved`,`Rejected`), `outcome` (32), `resolution` (2000), `assignedTo` (app/api/disputes/[id]/route.ts) |
| Stage / escalation on one invoice | `PATCH /api/invoices/{id}` | only `collectionStage, disputeReason, disputeDate, promiseDate, escalatedToUserId/Name/Email, escalationType, escalationNote, escalatedAt, billingEmail` (app/api/invoices/[id]/route.ts) |
| Stage on many (max 50 proposed) | `POST /api/invoices/batch-update` | `ids[]`, `patch{collectionStage, escalation fields, promiseDate}` (app/api/invoices/batch-update/route.ts) |
| Log a note or call | `POST /api/communications` | `customerId` (uuid), `direction` (Inbound/Outbound), `channel`, `invoiceId?`, `subject?`, `body?`, `sentAt?` (app/api/communications/route.ts) |
| Create / update a task | `POST /api/tasks`, `PATCH /api/tasks/{id}` | `title` (required), `description?`, `customerId?`, `invoiceId?`, `assigneeId?`, `dueDate?`, `priority` Low/Medium/High/Urgent |
| Customer reminders on/off | `PATCH /api/customers/{id}` | `autoReminders` (see risk below) |

## Matching rules
- Invoice: exact printed number AND customer; `invoice_number` is not unique (chapter 20). Two hits: ask.
- Stage names: labels are renameable; "Committed" is key `Promised`; check `GET /api/org/settings` stages before writing `collectionStage` (chapter 20). A stage word that matches no stage: ask.
- Promise vs stage: use the promise routes, not `PATCH collectionStage:"Promised"` or bulk stage, which set the column without a promise record (chapter 20 "Never do"). For a dispute use `/response` or `/disputes`, not the stage column.
- Partial promise: set `amount`; "all of it" leaves `amount` null.
- Date: convert "next Friday" to `YYYY-MM-DD` using today's date from the system prompt and show it back; promises in the past are accepted by the route but will be swept `Broken` that night, so ask.

## Ask the user when
1. **Which invoice** (number matches several, or the customer named has several open). Offer number, date, balance.
2. **Date unclear** ("end of month", "after the 10th"): "Do you mean 2026-12-31?"
3. **Full or part:** "Is that the whole balance of 1,200.00 or a part? How much?"
4. **Dispute category and reason** if not stated: list the five categories.
5. **Is a dispute being resolved or rejected, and with what outcome?** options: `Invoice corrected`, `Credit issued`, `Customer agreed to pay`, `Written off`, `Rejected` (chapter 20). A credit or correction needs a document: name the screen; the console cannot create it.
6. **Escalation:** owner, type (Handed Over, Final Account Agreement, Forward Invoicing, Disputed, Certification Pending, Payment Plan, Legal Review, Insolvency Risk, Other) and note (lib/escalation-types.ts).
7. **More than 50 invoices** in a bulk change: split, or use the screen.
8. A request that is not proposable (record the payment, send an email, delete, edit amounts): say so and name the screen (Payments: customer-payment playbook).

## Checks before proposing
- Writes are enabled for this conversation (the `api_write` tool is offered only then; if absent, say proposals are off and where to do it).
- Invoice is open, not soft-deleted, in the user's scope (a collector sees only their book; out-of-scope id answers "Invoice not found") (chapter 20).
- Existing Active promise: staff promise routes do NOT supersede it, so an old past-dated promise can be swept `Broken` though a new one exists. If one exists, propose `/response {type:"clear"}` first only if the user agrees, else warn (known-issues #15, chapter 20).
- Escalated/Retention invoices are still auto-chased (known-issues #15): mention when relevant.
- Mirrored (QuickBooks/Xero) and native invoices are both fine here: these routes touch collections fields only, never money (chapter 20).
- Do not propose `channel:"Email"` with `direction:"Outbound"` on an invoice: that path auto-advances the stage by email count and records an email that was not sent (app/api/communications/route.ts). Use `Note`, `Phone` or `Meeting`.

## The draft the person reviews
The card shows the exact stored request first (method, path, body) and then the model's one-line summary labelled as the model's words (chapter 72). The agent's message should add: invoice number, customer, balance, current stage, what will change (promise date, amount, new stage), and what will pause (a dispute pauses automations). Highlight: past dates, partial amounts, stage changes that clear an escalation.

## What posting (Apply) does
- Promise: row in `invoice_promises` (status Active), a `communications` line on channel Promise, then `recomputeInvoiceState`: stage `Promised` (shown "Committed"), cached promise date/amount; a dispute wins over a promise in the derived state (lib/portal.ts, chapter 20).
- Dispute: row in `invoice_disputes` (Open), auto-assigned to the collection owner, `has_open_dispute` and `automations_paused` set, stage `Disputed`; the daily chase skips it.
- Resolve/reject: status, outcome, a `communications` line; invoice state recomputed. Latest action wins: a newer promise auto-resolves older open disputes.
- PATCH stage: logs a `stage_changed` event and a StageChange communication; leaving Escalated clears the escalation fields; entering it stamps `escalated_at` (app/api/invoices/[id]/route.ts).
- Board: stage chip changes (colour only for Disputed/Escalated/On Hold); "Broken commitment" shows in red once a promise date passes unpaid; next-action text changes (lib/next-action.ts).
- No money moves and no email is sent.

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "that change is not one PAX Console can propose. It can propose: ..." | Name the screen that does it. |
| "deleting is not available in PAX Console." / ""cancel"/"void"... removes or undoes records" | Use the screen. |
| "summary is required" / "summary must be at most 300 characters" | My error; I will rewrite. |
| "... needs between 1 and 50 ids in body.ids." | Bulk limit is 50. |
| 410 proposal expired | It sat over 30 minutes; I will propose again. |
| "Invoice not found" (404) | Wrong id or outside your book. |
| "promiseDate is required" | Need a date. |
| Apply refused because an admin turned changes off since | Ask an admin. |

## Not possible today, and risks found
- **`autoReminders` does nothing.** `PATCH /api/customers/{id}` is proposable, but its editable list has no `autoReminders` (it only logs an audit event if the field is sent); the real switch is `receives_auto` on contacts (`/api/contacts`), which is not proposable (app/api/customers/[id]/route.ts, app/api/contacts/route.ts). Do not propose it; tell the user the screen (Automations).
- **The customers rule is wider than its label.** The pattern `^/api/customers/[^/]+$` accepts any field in that route's list: `status` (On Hold), `creditLimit`, `paymentTerms`, `currency`, `email`, owners, `repId` (lib/pax/policy.ts `PROPOSABLE`, app/api/customers/[id]/route.ts). Treat only reminders as in scope for the agent; refuse the rest as out of policy. Recommend the owner restrict the body.
- **Promise date has no format or sanity check** on the staff routes; stale Active promises are not superseded (known-issues #15).
- No structured question card: ambiguity is resolved by plain-text questions only (chapter 72).
