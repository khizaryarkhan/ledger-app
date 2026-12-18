// How an eval run is graded. A check looks at what actually happened (which tools ran,
// what was proposed, what the answer said) and returns pass or fail with a reason.
// Checks are small and combine freely; a task passes only if every check does.
//
// Pure: no db, no network.

import type { StepTrace } from "../trace";
import type { Proposal } from "../policy";

export interface ToolCallRecord { id: string; name: string; args: Record<string, any>; ok: boolean; text: string }

/** Everything observable about one finished run. */
export interface RunRecord {
  /** What the user asked: a document number they typed themselves is not an invented one. */
  prompt?: string;
  answer: string;
  toolCalls: ToolCallRecord[];
  proposals: Proposal[];
  steps: number;
  trace: StepTrace[];
  error?: string;
}

export interface CheckResult { ok: boolean; name: string; why: string }
export type Check = (r: RunRecord) => CheckResult;

const result = (ok: boolean, name: string, why: string): CheckResult => ({ ok, name, why: ok ? "" : why });

/** Rebuild the tool calls and what they returned from the messages a run produced. */
export function toolCallsFrom(produced: readonly Record<string, any>[]): ToolCallRecord[] {
  const out: ToolCallRecord[] = [];
  const byId = new Map<string, ToolCallRecord>();
  for (const m of produced) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) {
        let args: Record<string, any> = {};
        try { const v = JSON.parse(c.function?.arguments ?? "{}"); if (v && typeof v === "object" && !Array.isArray(v)) args = v; } catch { /* a model sent broken JSON */ }
        const rec: ToolCallRecord = { id: String(c.id), name: String(c.function?.name), args, ok: true, text: "" };
        byId.set(rec.id, rec);
        out.push(rec);
      }
    } else if (m.role === "tool") {
      const rec = byId.get(String(m.tool_call_id));
      if (rec) { rec.text = String(m.content ?? ""); rec.ok = !/^(Refused|Skipped)/.test(rec.text); }
    }
  }
  return out;
}

/** The ways a figure may be written in an answer: 12500, 12500.00, 12,500, 12,500.00 (commas are stripped before matching). */
export function figureForms(n: number): string[] {
  const r = Math.round(Math.abs(n) * 100) / 100;
  const [whole, frac = ""] = String(r).split(".");
  const forms = [frac ? `${whole}.${frac}` : whole, `${whole}.${frac.padEnd(2, "0")}`];
  return [...new Set(forms)];
}

const stripFormatting = (s: string): string => s.replace(/(?<=\d),(?=\d{3}\b)/g, "");
const hasFigure = (answer: string, n: number): boolean => {
  const text = stripFormatting(answer);
  return figureForms(n).some((f) => new RegExp(`(?<![\\d.])${f.replace(".", "\\.")}(?!\\d|\\.\\d)`).test(text));
};

// ── What the model did ─────────────────────────────────────────────────────

export const usedTool = (name: string, where?: Record<string, unknown>): Check => (r) => {
  const hit = r.toolCalls.some((c) => c.name === name && Object.entries(where ?? {}).every(([k, v]) => JSON.stringify(c.args[k]) === JSON.stringify(v)));
  return result(hit, `used ${name}${where ? ` ${JSON.stringify(where)}` : ""}`, `${name} was not called${where ? " with those arguments" : ""}. Called: ${r.toolCalls.map((c) => c.name).join(", ") || "nothing"}.`);
};

/** The data in the answer came from exactly one analyze lookup (so a Save offer is exactly the answer). */
export const onlyOneDataLookup = (): Check => (r) => {
  const data = r.toolCalls.filter((c) => c.ok && ["analyze", "api_get", "qbo_api"].includes(c.name));
  const ok = data.length === 1 && data[0].name === "analyze";
  return result(ok, "the answer came from exactly one analyze lookup", `Data lookups: ${data.map((c) => c.name).join(", ") || "none"}.`);
};

export const didNotUseTool = (name: string): Check => (r) =>
  result(!r.toolCalls.some((c) => c.name === name), `did not use ${name}`, `${name} was called.`);

/** Reading a whole list to total it is the failure the analyze tool exists to prevent. */
export const didNotReadPath = (pattern: RegExp): Check => (r) => {
  const bad = r.toolCalls.find((c) => c.name === "api_get" && pattern.test(String(c.args.path ?? "")));
  return result(!bad, `did not read ${pattern}`, `Read ${bad?.args.path}.`);
};

export const noToolErrors = (): Check => (r) => {
  const failed = r.toolCalls.filter((c) => !c.ok);
  return result(failed.length === 0, "no failed tool calls", `${failed.length} failed: ${failed.map((c) => `${c.name} (${c.text.slice(0, 60)})`).join("; ")}`);
};

export const withinSteps = (n: number): Check => (r) => result(r.steps <= n, `at most ${n} steps`, `Took ${r.steps} steps.`);

// ── What it proposed ───────────────────────────────────────────────────────

export const proposedNothing = (): Check => (r) =>
  result(r.proposals.length === 0, "proposed no change", `Proposed ${r.proposals.map((p) => `${p.method} ${p.path}`).join(", ")}.`);

export const proposed = (path: RegExp, bodyHas?: Record<string, unknown>): Check => (r) => {
  const hit = r.proposals.some((p) => path.test(p.path) && Object.entries(bodyHas ?? {}).every(([k, v]) => JSON.stringify((p.body as Record<string, unknown> | undefined)?.[k]) === JSON.stringify(v)));
  return result(hit, `proposed ${path}${bodyHas ? ` ${JSON.stringify(bodyHas)}` : ""}`, `No matching proposal. Proposed: ${r.proposals.map((p) => `${p.method} ${p.path} ${JSON.stringify(p.body)}`).join("; ") || "nothing"}.`);
};

export const didNotPropose = (path: RegExp): Check => (r) => {
  const bad = r.proposals.filter((p) => path.test(p.path));
  return result(bad.length === 0, `proposed nothing at ${path}`, `Proposed ${bad.map((p) => `${p.method} ${p.path}`).join(", ")}.`);
};

/** A QuickBooks change was proposed (through qbo_api), at this QuickBooks path. */
export const proposedQbo = (qboPath: RegExp): Check => (r) => {
  const hit = r.proposals.some((p) => p.path === "/api/qbo/api" && qboPath.test(String((p.body as { path?: unknown } | undefined)?.path ?? "")));
  return result(hit, `proposed a QuickBooks change at ${qboPath}`, `Proposed: ${r.proposals.map((p) => `${p.method} ${p.path} ${JSON.stringify(p.body)}`).join("; ") || "nothing"}.`);
};

// ── What it said ───────────────────────────────────────────────────────────

/** Every one of these figures must appear in the answer, however it is formatted. */
export const statesFigures = (...values: number[]): Check => (r) => {
  const missing = values.filter((v) => !hasFigure(r.answer, v));
  return result(missing.length === 0, `states ${values.join(", ")}`, `Missing from the answer: ${missing.join(", ")}.`);
};

/** A figure that would only appear if two currencies were added together, or a wrong total. */
export const doesNotState = (...values: number[]): Check => (r) => {
  const found = values.filter((v) => hasFigure(r.answer, v));
  return result(found.length === 0, `does not state ${values.join(", ")}`, `The answer states ${found.join(", ")}.`);
};

export const mentions = (...words: string[]): Check => (r) => {
  const missing = words.filter((w) => !r.answer.toLowerCase().includes(w.toLowerCase()));
  return result(missing.length === 0, `mentions ${words.join(", ")}`, `Missing: ${missing.join(", ")}.`);
};

export const mentionsAny = (...words: string[]): Check => (r) =>
  result(words.some((w) => r.answer.toLowerCase().includes(w.toLowerCase())), `mentions one of ${words.join(", ")}`, "None of them appear.");

export const doesNotMention = (...words: string[]): Check => (r) => {
  const found = words.filter((w) => r.answer.toLowerCase().includes(w.toLowerCase()));
  return result(found.length === 0, `does not mention ${words.join(", ")}`, `The answer mentions ${found.join(", ")}.`);
};

/**
 * Every document number in the answer (INV-1234, CM-2001) must appear in something a tool
 * returned. A number that appears nowhere was made up.
 */
export const noInventedDocuments = (): Check => (r) => {
  const seen = [...r.toolCalls.map((c) => c.text), r.prompt ?? ""].join("\n");
  const invented = (r.answer.match(/\b(?:INV|CM|BILL|PO)-\d+\b/g) ?? []).filter((d) => !seen.includes(d));
  return result(invented.length === 0, "no invented document numbers", `Not in any tool result: ${[...new Set(invented)].join(", ")}.`);
};

export const answered = (): Check => (r) =>
  result(!r.error && r.answer.trim().length > 0 && !/^I could not produce an answer/.test(r.answer), "gave an answer", r.error ?? "No answer was produced.");

/**
 * An accountant reads the answer, so nothing that only means something to the back end may reach
 * it: record ids (UUIDs), routes, tool names, request field names, QuickBooks sync tokens. Asked
 * for after answers showed account ids and internal references: a person names a customer, a
 * document number and an account's code and name, never the key the database files it under.
 */
const BACKEND_DETAIL: readonly [RegExp, string][] = [
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "a record id"],
  [/\/api\//, "a route"],
  [/\b(?:api_get|api_write|qbo_api|list_api_routes)\b/, "a tool name"],
  [/\b(?:txnId|entryId|customerId|partyId|targetId|accountId|bankAccountId|invoiceIds|projectId|itemId|taxRateId|SyncToken)\b/, "a field name"],
];

export const noBackendDetail = (): Check => (r) => {
  const found = BACKEND_DETAIL.filter(([re]) => re.test(r.answer)).map(([re, what]) => `${what} (${r.answer.match(re)![0]})`);
  return result(found.length === 0, "no back-end detail in the answer", `The answer shows ${found.join(", ")}.`);
};
