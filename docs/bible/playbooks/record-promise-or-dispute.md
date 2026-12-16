---
id: record-promise-or-dispute
title: Record a promise to pay, a dispute, a stage change, a note or a task on an invoice
triggers: [customer promised to pay, promise to pay, they will pay on, customer disputes the invoice, dispute this invoice, mark as committed, escalate this invoice, move to on hold, log a call, add a note, create a task, resolve the dispute]
chapters: [receivables-and-collections, ai-console-and-mcp, parties-and-master-data]
---
# Promise, dispute, stage change, note, task

**Nothing changes until the person presses Apply.** `api_write` only proposes a card; Apply runs it as that person (lib/pax/tools.ts, lib/pax/policy.ts). Say "please review the card", never "done". A card expires after 30 minutes (`PROPOSAL_TTL_MS`, lib/pax/policy.ts) and at most 10 may wait at once (`MAX_PENDING`, app/api/pax-console/chat/route.ts).

**Talk in business words.** Customer name, invoice number (INV-1007), the stage as the app names it (Committed, Disputed, Escalated, Broken commitment), people by name. Write dates as 15 Jan 2027 and amounts as 1,200.00 EUR. Never ids, routes, field names or values such as `Promised` (lib/pax/prompt.ts, lib/pax/knowledge.ts `PRESENTATION_RULES`).

**Budget.** About 8 steps, up to 3 calls per step (lib/pax/agent.ts). Normal shape: one `analyze` call, then propose. Two steps.

**Works for every organisation.** These routes change collections fields only, never money, so they apply to invoices mirrored from QuickBooks or Xero as well as native ones (chapter 20, lib/pax/prompt.ts: "Collections work … stays in the app").

## Steps
1. **Find the invoice:** `analyze` `{ dataset:"receivables", filters:{ number:"INV-1007" }, withRows:true }` (add `customer` to narrow). Use the row's `txnId`: it is what `/api/invoices/{id}/...` takes, not the printed number (lib/pax/analysis.ts `ArRow`, lib/pax/knowledge.ts `RECIPES`). The row also gives `customerId`, `openBalance`, `stage`, `promiseDate`, `disputed` and `escalatedTo`, so a second read is rarely needed. Never search `/api/search` or `/api/invoices` for this. Only open invoices are returned; a paid invoice has nothing to promise.
2. **Only when needed:** an open dispute's id for resolving it comes from `api_get` `/api/responses` (rows carry `id`, `invoiceNumber`, `status`; app/api/responses/route.ts); the organisation's stage names from `api_get` `/api/org/settings`; people for an escalation from `/api/org/escalate-targets` (lib/pax/knowledge.ts `RECIPES`).
3. **Propose** with `api_write` (table below) and a one-sentence summary, e.g. "Record Acme Ltd's promise to pay INV-1007 (1,200.00 EUR) in full by 15 Jan 2027."

| Intent | Proposal | Body (from the route code) |
|---|---|---|
| Promise to pay | POST `/api/invoices/{txnId}/promises` | `promiseDate` (YYYY-MM-DD; required, not format-checked), `amount?` (leave out = full balance), `note?` (app/api/invoices/[id]/promises/route.ts) |
| Promise that also ends a dispute | POST `/api/invoices/{txnId}/response` | `{ type:"promise", promiseDate, amount?, note? }`; resolves open disputes as "Customer agreed to pay" (app/api/invoices/[id]/response/route.ts) |
| Raise a dispute | POST `/api/invoices/{txnId}/disputes` | `category` (`Wrong Amount`, `Already Paid`, `Goods/Service`, `Duplicate`, `Other`; anything else becomes Other), `reason?` (app/api/invoices/[id]/disputes/route.ts) |
| Clear promise and dispute | POST `/api/invoices/{txnId}/response` | `{ type:"clear" }` |
| Acknowledge, resolve or reject a dispute | PATCH `/api/disputes/{id}` | `status` (`Open`, `Under Review`, `Resolved`, `Rejected`), `outcome?`, `resolution?`, `assignedTo?` (app/api/disputes/[id]/route.ts) |
| Stage or escalation, one invoice | PATCH `/api/invoices/{txnId}` | `collectionStage`, `escalatedToUserId/Name/Email`, `escalationType`, `escalationNote` (app/api/invoices/[id]/route.ts) |
| Stage on many invoices | POST `/api/invoices/batch-update` | `ids` (txnIds, at most 100 per proposal: `MAX_PROPOSAL_ROWS`, lib/pax/policy.ts), `patch{ collectionStage, escalation fields, promiseDate }` (app/api/invoices/batch-update/route.ts) |
| Note or call | POST `/api/communications` | `customerId` (required), `direction` (`Inbound`/`Outbound`, required), `channel` (`Note`, `Phone`, `Meeting`), `invoiceId?`, `subject?`, `body?`, `sentAt?` (app/api/communications/route.ts) |
| Task | POST `/api/tasks`, PATCH `/api/tasks/{id}` | `title` (required), `description?`, `customerId?`, `invoiceId?`, `assigneeId?`, `dueDate?`, `priority` Low/Medium/High/Urgent (app/api/tasks/route.ts) |

## Ask the user (once, all together, only what you could not read)
- Which invoice, when the number or customer matches more than one.
- The date, when unclear ("end of month" -> "31 Dec 2026?"); a date already past will be marked a broken commitment that night.
- Full balance or part, and how much.
- Dispute category and reason, if not stated.
- Resolving a dispute: the outcome (Invoice corrected, Credit issued, Customer agreed to pay, Written off, Rejected) (chapter 20). A correction or credit is a document: see `customer-credit-note`.
- Escalation: to whom, which type (lib/escalation-types.ts) and a note.

## Matching rules
- Invoice: number AND customer; invoice numbers are not unique (chapter 20).
- Stage words: stage labels are the organisation's own; match the user's word to a stage that exists, else ask.
- A promise goes through the promise routes, a dispute through the dispute routes, never by setting the stage alone: the stage column without a promise or dispute record is a stage with nothing behind it (chapter 20).

## Never do
- Never log a note as `channel:"Email"` with `direction:"Outbound"` on an invoice: it records an email that was never sent and moves the stage (known-issues #23). Use Note, Phone or Meeting. To actually send an email, POST `/api/invoices/bulk-send` (lib/pax/knowledge.ts `CHANGE_RECIPES`), when the organisation allows email.
- Never propose `autoReminders` on a customer: `PATCH /api/customers/{id}` does not save it (not in its editable list, app/api/customers/[id]/route.ts). Reminders are switched per contact (`receivesAuto`, app/api/contacts/route.ts); point the user to the Automations screen.
- Never change a customer's status, credit limit, terms, currency or owner as a side effect of collections work; only when the user asks for exactly that.
- Never say a promise or dispute is recorded before Apply.

## What Apply does
- Promise: an Active promise record and a timeline line; the invoice reads Committed with the date and amount; a later missed date reads Broken commitment (lib/portal.ts `recomputeInvoiceState`, chapter 20).
- Dispute: an Open dispute assigned to the collection owner; reminders pause and the invoice reads Disputed.
- Resolve or reject: status and outcome recorded, invoice state recomputed. A newer promise resolves older open disputes.
- Stage change: logged on the timeline; leaving Escalated clears the escalation (app/api/invoices/[id]/route.ts).
- No money moves and no email is sent.

## Refusals and what to tell the user
| Message | Say |
|---|---|
| "deleting is not available in PAX Console." / "... removes or undoes records ..." | Name the screen that does it. |
| "one proposal may name at most 100 records." | Split it, or use the board. |
| "Refused: 10 proposals are already waiting." | Apply or reject the waiting cards first. |
| Proposal expired | It waited over 30 minutes; I will propose it again. |
| "Invoice not found" / "Not found" (404) | Outside your book, or a wrong invoice. |
| "promiseDate is required" | I need a date. |
| Apply refused because changes were switched off | Ask an admin (Admin controls). |

## Known gaps
- No tool reads a pasted screenshot; the chat takes text only (lib/pax/tools.ts).
- Staff promise routes do not supersede an earlier Active promise, and Escalated and Retention invoices are still chased (known-issues #15). If an older promise exists, offer to clear it first.
- The promise date is not format-checked on the staff routes; always send YYYY-MM-DD.
