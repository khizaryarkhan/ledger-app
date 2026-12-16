# The Bible of Prime Accountax

**Purpose.** The single reference the PAX agents (and any new engineer) read to understand what this application is, how it behaves, what it refuses to do, and where to look. It exists so an agent never has to guess about accounting behaviour: a wrong guess in a ledger is an error in someone's books.

**Audience.** First the AI agents in the PAX Console, then people.

## Two layers, three kinds of file

| Layer | Where | How it stays true |
|---|---|---|
| **Generated reference** | `generated/` | Built from the code by `npm run bible:generate`. `tests/bible-fresh.test.ts` fails the build if it is out of date. Never edit by hand. |
| **Chapters** | `chapters/` | Written from the code, every rule citing the file it was verified in. Updated by a person or an agent when a rule changes. Not machine-checked. |
| **Playbooks** | `playbooks/` | Step-by-step "how do I do this task" guides for an accountant's requests, built on the chapters. |

## Order of trust

When two sources disagree, believe them in this order:

1. **The code.** What the system actually does.
2. **The generated reference.** It is read from the code.
3. **The chapters and playbooks.** Written from the code, but a person can forget to update them.
4. **`CLAUDE.md` and the older `docs/` handover set.** Useful history. `CLAUDE.md` is an engineering log, partly out of date; `docs/01`–`11` were last verified in September 2026 and predate native accounting, EDI, Resources and the AI console.

If an agent finds that a chapter contradicts what a tool returns, **the tool is right**: say so and flag the chapter, do not argue with the data.

## How an agent should use it

1. Start with the playbook that matches the task, if there is one.
2. Read the chapter it points to for the rules and the "Ask the user when…" list.
3. Look up exact tables, routes and screens in `generated/` (`schema.md` has one `### table` block per table; `routes.md` lists every route with its query and body fields).
4. **Never state a rule you did not find here or verify with a tool.** Say "I'm not certain" and ask.
5. Numbers (balances, totals, counts) never come from the bible. They come from a tool call, every time.

## Chapters

| File | Covers |
|---|---|
| `chapters/10-accounting-core.md` | The ledger: immutability, period lock, linked transactions, dimensions, control accounts |
| `chapters/11-documents-and-posting.md` | Every document type, its minimum fields, what it posts, edit/delete rules |
| `chapters/12-tax-currency-and-periods.md` | Tax codes, inclusive pricing, multi-currency, fiscal year, book close |
| `chapters/13-financial-reports-and-statements.md` | Statements, comparatives, export, IFRS, budgets, fixed assets |
| `chapters/14-reports-catalogue.md` | **Every report in the app**: the question it answers, its columns, controls, route, gate, export, and which report to choose |
| `chapters/20-receivables-and-collections.md` | Invoices, the board, promises, disputes, escalation, aging |
| `chapters/21-customer-communications-and-portal.md` | Chase emails, references, inbox, the customer portal |
| `chapters/22-provider-sync-and-data-studio.md` | QuickBooks / Xero / Sage mirroring, webhooks, Data Studio |
| `chapters/30-purchasing-and-payables.md` | POs, receipts, three-way match, bills, supplier payments |
| `chapters/31-sales-orders-and-shipping.md` | Estimates, sales orders, shipments, invoicing from shipments |
| `chapters/32-parties-and-master-data.md` | Customers, suppliers, employees, terms, contacts, part numbers |
| `chapters/33-payables-workspace-and-approvals.md` | Payables workspace, bill approval (in-app and approver link), payment runs, supplier queries, insight screens, stock-posting approvals |
| `chapters/40-inventory-and-costing.md` | Items, lots, FIFO, locations, counts, stock vs ledger |
| `chapters/41-manufacturing-and-job-work.md` | BOMs, manufacturing orders, completion, job work |
| `chapters/42-posting-groups-and-account-roles.md` | Which accounts stock and production post to |
| `chapters/43-barcodes-gs1-and-sscc.md` | Barcodes, GS1, pallet labels |
| `chapters/50-edi-overview-and-partners.md` | EDI partners, test/live, control numbers |
| `chapters/51-edi-documents.md` | Each EDI document, what it creates, what it refuses |
| `chapters/52-edi-gateway-and-operations.md` | The SFTP/AS2 gateway and its operation |
| `chapters/60-resources-and-timesheets.md` | Bookings, timesheets, approval, compliance |
| `chapters/61-people-roles-and-access.md` | People, roles, scope, who can do what |
| `chapters/62-equipment-and-machines.md` | Machines, downtime, utilisation |
| `chapters/70-platform-tenancy-security-and-modules.md` | Tenancy, module gating, auth, audit |
| `chapters/71-billing-admin-and-white-label.md` | Subscriptions, admin portal, branding |
| `chapters/72-ai-console-and-mcp.md` | **What the AI console can and cannot do today** |
| `chapters/73-engineering-gotchas.md` | Traps that have already cost us |
| `chapters/74-screens-and-ui-conventions.md` | Where screens are and how they behave |
| `chapters/75-settings-and-configuration.md` | Every Settings screen: what it changes, who may change it, whether PAX may; the employee and collector portals |

Generated: `generated/modules.md`, `routes.md`, `pages.md`, `schema-index.md`, `schema.md`.

**Also read `known-issues.md`.** It lists behaviours of the system that an agent must not promise away (for example, that a native bill does not refuse a repeated supplier reference, or that a restricted role can still write to shared records). Each item says whether it was verified or only reported.

## Rules for writing or changing a chapter

- Plain English first, identifiers in backticks. Short.
- **Every rule ends with the file it was verified in.** A rule with no source is an opinion; leave it out.
- A rule that has no test and is not generated can rot. Say what would make it false, so the next person knows when to update it.
- No money figures, no counts that change, no dates other than a "verified" line.
- Put what an agent must **ask the user** in its own section. Confusions are resolved by asking, never by guessing.
- Put what the system **refuses** in its own section, so an agent can say no for the right reason.

## Keeping it true

- After changing the schema, a route or a module: `npm run bible:generate`, and commit the result. The test enforces this.
- After changing a rule a chapter describes: update that chapter in the same change.
- Found a chapter that is wrong: fix it and note what was wrong. A wrong bible is worse than none.
