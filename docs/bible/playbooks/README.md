# Playbooks

A playbook is the procedure the PAX agent follows for one accountant request: which tool to call, with which fields, in what order, what to ask, and what never to do. Read `../README.md` and `../known-issues.md` first.

**Nothing changes until the person presses Apply.** The agent reads with `analyze`, `api_get` and `bible`, and changes things only by proposing with `api_write` (or `qbo_api` POST for QuickBooks, admins only): the request is stored and shown as a card, and Apply runs it as that person, so their role, approval thresholds and posting rules decide whether it succeeds (lib/pax/tools.ts, lib/pax/policy.ts). Proposals may not delete, void or undo, change settings or rules, or name more than 100 records (lib/pax/policy.ts).

## Shared rules (every playbook)
- **Steps are scarce**: about 8 per conversation that may propose, up to 3 tool calls per step (lib/pax/agent.ts). Batch independent lookups in one step, ask the user once, then propose. Trust the routes named here and in `CHANGE_RECIPES`; do not probe with `list_api_routes` (lib/pax/knowledge.ts `CHANGE_RULES`).
- **Check for duplicates before creating** a customer, supplier or item, and stop and ask if one exists (lib/pax/knowledge.ts `ENTRY_RULES`). Before creating a new record, ask once for the details in lib/pax/create-profiles.ts (`CREATE_ASK_INTRO`).
- **Talk in business words**: names, document numbers (INV-1001, BILL-0042), account names, dates as 15 Dec 2026, amounts as 12,500.00 USD. Never ids, routes, field names, tool names or JSON (lib/pax/knowledge.ts `PRESENTATION_RULES`, lib/pax/prompt.ts).
- **Books in QuickBooks, Xero or Sage**: never create documents with `/api/documents` (lib/pax/prompt.ts). Collections work (promises, disputes, stages, notes, tasks) stays in the app.
- **No tool reads an uploaded file**: the chat takes text only, so the user types or pastes a document's contents (app/api/pax-console/chat/route.ts, lib/pax/tools.ts).

Each playbook has the same sections: Steps, Ask the user, Matching rules, Never do, What Apply does, Refusals and what to tell the user, Known gaps.

## Supplier side
| Playbook | Use when |
|---|---|
| `bill-from-uploaded-document.md` | A supplier bill with no PO: supplier, lines as items or accounts, tax, due date, duplicate check |
| `bill-against-po-and-receipt.md` | Three-way match: PO, goods receipt, invoice; quantities, price difference, whole-receipt billing |
| `supplier-credit-note.md` | `VendorCredit`: reason, goods returned or price credit, applying it to a bill |
| `pay-a-supplier-bill.md` | `BillPayment`: bank account, allocation to bills, part payment, credits |
| `expense-or-receipt.md` | Paid at the time: `Expense` and the paying account |

## Customer side
| Playbook | Use when |
|---|---|
| `invoice-from-handwritten-document.md` | A customer invoice checked against the sales order and its shipments |
| `invoice-without-order.md` | An invoice or sales receipt with no sales order behind it |
| `customer-payment.md` | Money received from a customer, applied to invoices |
| `customer-credit-note.md` | A credit note or refund to a customer, reason, goods returned, applying it |
| `record-promise-or-dispute.md` | A promise to pay, a dispute, a stage change, a note or a task on an invoice |

## Keeping them true
Every claim ends with the file it was verified in. When a route, field or refusal message changes, update the playbook in the same change, then run `npm run bible:generate` (the agent reads the compiled copy in lib/pax/bible-data.ts). If a playbook disagrees with a tool result, the tool is right: say so and flag the playbook.
