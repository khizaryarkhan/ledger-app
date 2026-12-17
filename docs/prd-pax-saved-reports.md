# PAX Console: saved, refreshable and shareable reports

Status: **Stage 0 (design and threat model). No code is written.** Nothing here ships until each stage's gate is approved.
Date: 2026-12-17.

## 1. Goal

A user asks the PAX Console for a report. If the answer was a pure lookup, a **Save report** button appears. The saved
report can be **refreshed** at any time and, in a later stage, **shared** with specific people, a group or everyone.

The rule that makes this safe: **we save the recipe (a validated definition), never the figures, and every run
executes under the viewer's own access.**

## 2. Non-goals (this design)

- No model-written SQL, ever. No free-form data access.
- No writes. A report can never propose, apply, send or change anything.
- No saved AI prose as fact. Commentary is regenerated or left out.
- No report builder screen (the earlier prototype is a possible later editing surface, not part of Stage 1 to 3).
- No payroll, personal details or any dataset not already served by `analyze`.
- No scheduled or emailed reports (separate piece, later).

## 3. What already exists (read from the code on 2026-12-17)

| Fact | Where | Why it matters |
|---|---|---|
| `analyze` already takes a strict, validated definition: `dataset` (receivables, payments, payables, bank), `groupBy`, `asOf`/`from`/`to`, `limit`, `withRows`, and a closed `filters` object. Unknown keys are refused (`.strict()`). | `app/api/pax-console/analyze/route.ts` | **The saved definition can be exactly this schema.** No new query surface is needed for v1. |
| It runs as the signed-in user: `requireOrg()`, then `getRepScope(orgId, role, repId)` narrows rows; payables and bank are refused to a rep (403); module gates apply (`requireModule`). | same | Access is already enforced where the query runs. A shared report inherits it for free, provided refresh calls this same code as the viewer. |
| Totals come from the AR aging engine and the payables/bank summarisers; money is never added across currencies. | `lib/pax/analysis*.ts`, `lib/ar-aging.ts` | Figures are code, not model text. |
| Saved views already exist for the finance statements: personal, org and user scoped on every query, settings only, validated again on load (`pickOption`/`pickDate`), capped per report, unique by name. | `app/api/accounting/report-views/route.ts`, `lib/reports/saved-views.ts` | A proven pattern to copy: scoping inside every WHERE, unique index deciding races, limits, never figures. |
| Pending proposals are stored server-side and a person's click runs them. | `pax_pending_actions` | A precedent for "the model proposes, the server stores, the person decides". |
| Each answered turn logs a `pax_turn` audit event with numbers and tool names only, never content. | `lib/pax/trace.ts` | The audit style to follow: facts and counts, no figures. |
| `/api/pax-console` is blocked from every AI tool (`BLOCKED_PREFIXES`). | `lib/mcp/policy.ts` | Saved reports cannot be read or edited by an outside AI connection. Keep it that way. |

**Consequence for the plan:** I earlier proposed a new `run_report` tool. The code shows `analyze` already is that tool.
Stage 1 therefore does not add a new query path. It (a) tightens routing so report requests always use `analyze`,
(b) extracts `analyze`'s handler body into a function that both the chat tool and Refresh call, and (c) adds evals.

## 4. Core design

### 4.1 The saved definition

```
{
  v: 1,                       // definition version, checked on every load
  title: string,              // what the user named it
  body: <analyze Body>,       // the exact strict schema above; nothing else
  asOf: "today" | "fixed",    // how asOf behaves on refresh (fixed keeps body.asOf)
  columns?: [...]             // optional presentation only, from a closed list per dataset
}
```

- `body` is parsed with the **same zod schema the route uses**. A definition that no longer parses is shown as
  "needs attention" and is **never partially run**.
- Dates are literal `YYYY-MM-DD` strings. A relative "today" is resolved at refresh from the **browser's local date**
  (as the PDF export route already requires), not the server's UTC clock.
- Maximum size and field lengths are bounded by the schema itself.

### 4.2 Saving

1. The chat route already sees each `analyze` call and its validated arguments. It sends a `report` event with the
   definition for every successful `analyze` result. **The definition comes from the server's validated arguments,
   not from the model's prose.**
2. The client shows **Save report** under that result only. Turns that proposed any change show no Save button.
3. `POST /api/pax-console/reports { title, definition }`: the server **re-validates** the definition (the client is
   untrusted), checks the viewer may run it now (module, role, rep rule), then stores it.
4. Limits: 50 reports per person, unique by name (case-insensitive) per person, one race-safe unique index.

### 4.3 Refreshing

`POST /api/pax-console/reports/[id]/run { today }`:
1. `requireOrg()`. The report is loaded **scoped by org and (owner, or an audience that includes the caller)** inside
   the WHERE clause, so a guessed id returns 404.
2. Re-validate the stored definition.
3. Call the **same shared function** the chat `analyze` tool calls, with the **caller's** `orgId`, `role`, `repId`.
   Never the owner's. Rep scope, module gates and custom-role gates apply to the viewer.
4. Return the figures plus `ranAt`, `asOf` and the dataset's own `note` (source and caveats). The UI always shows
   "as at <date and time>".
5. No figures are written to the database. Nothing is cached server-side.
6. Rate-limited per user (reuse the DB rate limit). No model call is made on refresh.

### 4.4 Data model (Stage 2, additive migration, applied to the dev branch first, checked with `db:verify`)

`pax_saved_reports`: `id`, `org_id` (FK, cascade), `owner_user_id` (FK, cascade), `title` (varchar 120),
`definition` (jsonb), `definition_version` (int), `created_at`, `updated_at`. Unique `(org_id, owner_user_id, lower(title))`.
Index `(org_id, owner_user_id)`. **No figures column, no last result.**

Stage 3 adds `pax_report_shares`: `report_id` (FK, cascade), `org_id`, `audience_type` (`person` | `group` | `org`),
`audience_ref` (user id or role/group id), unique per (report, type, ref). Sharing is **view-only** in the first release.

### 4.5 Sharing rules (Stage 3)

- A share gives the recipient the **definition**, never data and never the owner's access.
- Recipients see only what **their own** role, rep scope and module gates allow. A collector who opens a shared
  payables report gets the same refusal they would get asking directly.
- Admin rights do not widen data through a report (same rule NetSuite documents for its workbooks).
- Recipients can **save a copy** (becomes their own, unshared). They cannot edit the owner's.
- A person without the `pax_console` module cannot open a report shared with them (the route is module-owned).
  The share screen says so instead of silently failing.
- **Bank balances are owner-only in the first release** (not shareable): the highest-sensitivity dataset in `analyze`.
  Decision flagged in section 9.
- Default audience is always "just me". Changing it is an explicit action with a confirmation naming who gains it.

### 4.6 Routing the model to the right tool (the "training")

Done in the tool and the tests, not in the model:
- `knowledge.ts` rule: a request for a report, list, breakdown, aged analysis, "by customer/supplier/stage" **must**
  use `analyze`. Never assemble a table from loose lookups.
- If no dataset fits, the answer says so and points to the screen. It never approximates. This is logged as a
  capability gap (separate piece, designed earlier).
- Judgment questions (why, what changed) remain normal answers and are not saveable.

## 5. Invariants (each becomes a test)

1. A saved definition contains only keys the `analyze` schema allows. Extra keys are refused on save and on load.
2. Refresh always runs with the **caller's** identity. A source-level guard proves the run path never reads the
   owner's id for access decisions.
3. Every query against `pax_saved_reports` / `pax_report_shares` filters by `org_id` and the caller inside the WHERE.
4. No figure from a run is persisted (guard: the run path imports no insert/update on report tables).
5. Save is unavailable for any turn that proposed a change, and the server refuses a definition not accepted by
   `analyze`'s schema.
6. The report routes are on the AI-connection deny list (`/api/pax-console` already is).
7. Totals stay per currency; a mixed-currency report never shows a single summed figure.
8. A refresh of an unchanged report on unchanged data returns identical figures (deterministic replay).
9. Audit events contain ids, dataset, group-by and counts, never figures, names or filter text.

## 6. Threat model

| # | Threat | Mitigation | Test |
|---|---|---|---|
| T1 | A shared report widens a viewer's data (runs as the owner) | Refresh uses the caller's identity only | Two-user test: owner is admin, viewer is a rep. The viewer's result equals a direct `analyze` by that rep. Proven to fail if the run used the owner's id. |
| T2 | A hand-edited definition reaches a forbidden dataset or field | Strict schema on save **and** on every load | Definition with an extra key, an unknown dataset or a bad groupBy is refused |
| T3 | An id guess reads or runs another person's or another organisation's report | org + owner/audience inside the WHERE; 404 on miss | Cross-org and cross-user fetch, run and delete all return 404 |
| T4 | A rep gains payables or bank through a shared report | The shared run path keeps the existing rep refusal (403) | Rep runs a shared payables report and gets the refusal |
| T5 | A module-disabled org or role-limited user runs a report | Same `requireOrg`/module gate as direct `analyze` | Role with no access to the module is refused |
| T6 | Figures drift or go stale and someone acts on old numbers | No stored figures; every refresh shows "as at" and the source note | UI test that the stamp is always present |
| T7 | Definition drift after a field is renamed or removed | `v` field; invalid definitions are "needs attention", never partly run | Load an old/invalid definition: no run, clear message |
| T8 | Mixed currencies summed into one figure | Inherited per-currency totals | Fixture with two currencies; no combined total anywhere |
| T9 | A save is forged to look model-made or to smuggle a write | Definition is only data for the read-only schema; the run path has no write capability | Source guard: run path calls no mutation |
| T10 | An AI connection (MCP) reads or edits saved reports | `/api/pax-console` stays on the deny list | Existing policy test extended to the new routes |
| T11 | Sharing to everyone by mistake | Default "just me"; confirmation naming the audience; bank not shareable | UI and API tests |
| T12 | Refresh used for abuse (load) | Per-user rate limit; bounded `limit`; no model call | Rate-limit test |
| T13 | Audit trail leaks content | Counts and ids only | Test that audit meta holds no figures or free text |
| T14 | Owner leaves or is deactivated | Their reports stay for existing recipients but cannot be edited; an admin can reassign or delete | Deactivated-owner test (decision in section 9) |
| T15 | A relative date resolves on the wrong day | Browser local date sent and validated; fixed dates stay literal | Date test across timezones (a date is a date) |

## 7. Evaluation (extends `npm run pax:eval`)

New tasks, each with plain-arithmetic expectations from the fixture:
- "Overdue invoices by customer" calls `analyze` (not a loose lookup) and totals match.
- "Receivables by stage", "payments received this month by method", "open bills by supplier", each per currency.
- A request with no dataset (for example payroll) is declined cleanly, with no invented table.
- A request in a read-only conversation never offers Save on a proposal.
- A saved definition, replayed, returns the same figures.
- Every answer must still pass `noBackendDetail()` (no ids, routes or field names shown).

Rule going forward: **every real report that goes wrong becomes a task.**

## 8. Stages and gates

| Stage | Contents | Gate to pass |
|---|---|---|
| **0** | This document | You approve scope, decisions in section 9, and threat model |
| **1** | Extract `analyze`'s body into a shared function (no behaviour change); routing rule in `knowledge.ts`; new evals; capability-gap event for "cannot report on that" | `tsc`, full suite, evals pass; unchanged `analyze` output proven by test; security review |
| **2** | `pax_saved_reports` migration (dev first, `db:verify`); Save and Refresh for **just me**; Saved reports list in the Console; audit events | Invariants 1 to 9 as tests, each proven to fail on the defect; security review; live check on the Test Organization only |
| **3** | Sharing (person, group, org), view-only; save-a-copy; owner-leaves rule | Cross-user and cross-role tests (T1, T3, T4, T5); dedicated security review; written list of what is not verified |
| **4** | More datasets one at a time (ledger, stock), each with its own field list, tests and sign-off | Per dataset |

Delivery rule: I do not push a stage to main until you have seen its gate summary.

## 9. Decisions needed from you

1. **Bank balances:** owner-only (my recommendation) or shareable to chosen people.
2. **Groups:** share to roles (custom roles already exist) or to a new "groups" concept. Recommendation: roles first.
3. **Orphaned reports** when the owner is deactivated: keep and let an admin reassign (recommended), or delete with the owner.
4. **Multiple lookups in one answer:** one Save per lookup (recommended for v1) or a "report pack".
5. **Lookups not through `analyze`** (for example a one-off list from another screen): not saveable in v1 (recommended); revisit in Stage 4.
6. **Per-person cap:** 50 reports (proposed).

## 10. Stage 1 results (2026-12-17) and what they change for Stage 2

Verified:
- **The agent loop has each `analyze` call's raw arguments** (`runCall` in `lib/pax/agent.ts`), so the server can validate them with `ANALYZE_BODY` and attach the `report` event itself. Confirmed by reading; the event is built in Stage 2.
- **The handler move changed nothing.** `tests/pax-analyze-route.test.ts` pins 23 snapshots (every dataset, every refusal, rep scoping) recorded on the OLD route and passing unchanged on the new code. Mutating the collector refusal or the rep scoping makes it fail, then it passes again once restored.
- **View-only custom roles are refused any POST** on a module they only view (`roleAllows`, `lib/api.ts`). So **Refresh must be a GET** (`/api/pax-console/reports/[id]/run?today=`), which also lets a view-only role refresh a report shared with them.
- Audit shape: `logEvent` with a meta object. Stage 1 added closed-code refusal counts (`refusals`) to `pax_turn`; Stage 2's report events follow the same rule (ids and counts only).
- Row cap: `MAX_LIMIT` is 200 rows or groups, payments ranges are capped at 366 days. Refresh needs no caching.
- Independent security review of the Stage 1 change: no critical or high findings.

New requirements for Stage 2 (from the review):
1. `runAnalyzeQuery` trusts the identity it is given. **The Refresh route must build `who` only from `requireOrg()`**, never from the stored report. A guard test already lists the only allowed importer (the analyze route); adding Refresh is a deliberate edit to that list.
2. **A stored definition is untrusted: re-parse it with `ANALYZE_BODY` on every run**, before calling `runAnalyzeQuery` (which takes an already-typed body and does not validate).
3. **The Refresh route needs its own `API_OWNERS` entry** (the `pax_console` module) or an explicit module check; module gating of receivables and payments rests on that registry, not on `runAnalyzeQuery`.

Capability gap found by the evals (not fixed, by design):
- **`analyze` cannot filter supplier bills by a due-date window** ("due this week"). That question is answered today by reading the bill list with `dueAfter` and `dueBefore`, which is not saveable in v1 (decision 5). Adding due-date filters to `ANALYZE_BODY` is a small, additive change worth doing before sharing ships.

Not verified: the live-model eval numbers are one provider and one model; the rate-limit helper to reuse for Refresh is chosen in Stage 2.

## 11. Honest limits

- Reports from `analyze` are only as complete as its four datasets. Anything else is declined, not approximated.
- Receivables figures come from synced QuickBooks/Xero data and can lag the source; the "as at" stamp and the dataset note say so.
- No outside research found a standard for saved, refreshable AI-generated reports or evals for reporting agents, so the
  replay design and its eval set are ours to prove, which is why it is staged.
