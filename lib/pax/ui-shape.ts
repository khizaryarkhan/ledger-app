// Turns stored OpenAI-format messages into what the chat screen draws: the
// user's words, a chip for each thing the assistant looked up, and its answer.
// Tool results and the system prompt are not shown — they are working material.

/** A change the model proposed, as the screen draws it. `body` is what will actually be sent. */
import { isAccountingSystemWrite, isSensitiveRoute } from "@/lib/mcp/policy";
import { AGENTS } from "@/lib/pax/dyeing/agents";
import { REPORT_REQUEST, type AgentId, type ReportRequest } from "@/lib/pax/dyeing/catalog";
import type { Report } from "@/lib/pax/dyeing/engine";
import { describeRequest, lookupLabel, titleFor } from "@/lib/pax/plain-request";

export interface UiAction {
  id: string;
  method: string;
  path: string;
  query: unknown;
  body: unknown;
  summary: string;
  /** id -> name for the records the request points at, so a card can show names. */
  names?: Record<string, string>;
  /** pending | running | applied | rejected | expired | failed */
  status: string;
  result: string | null;
}

export type UiBlock =
  | { kind: "user"; text: string }
  | { kind: "tool"; label: string }
  | { kind: "assistant"; text: string }
  | ({ kind: "action" } & UiAction)
  /** A dye house report: the request, never the figures. The screen works it out again, under today's access. */
  | { kind: "dyeing"; request: ReportRequest; report?: Report; /** When it was asked, for one read back later. */ askedAt?: string };

const MAX_LABEL = 90;

/**
 * The label kept in a turn's lookup notes, which the MODEL reads on the next question. It keeps
 * the route, because the model needs to know where it looked; people never see these.
 */
export function noteLabel(name: string, rawArgs: unknown): string {
  let args: Record<string, unknown> = {};
  try { const v = JSON.parse(String(rawArgs ?? "{}")); if (v && typeof v === "object") args = v; } catch { /* label from the name alone */ }
  const method = typeof args.method === "string" ? args.method : "";
  if ((name === "api_get" || name === "api_write" || name === "qbo_api") && typeof args.path === "string") {
    return `${name === "api_get" ? "Read" : name === "qbo_api" ? `QuickBooks ${method || "GET"}` : `Proposed ${method}`} ${args.path}`.slice(0, MAX_LABEL);
  }
  return toolLabel(name, rawArgs);
}

/** The chip a PERSON sees for something the assistant did. */
export function toolLabel(name: string, rawArgs: unknown): string {
  let args: Record<string, unknown> = {};
  try { const v = JSON.parse(String(rawArgs ?? "{}")); if (v && typeof v === "object") args = v; } catch { /* label from the name alone */ }
  // Chips are for people: say what was looked up or prepared, never the HTTP path.
  if (name === "api_get" && typeof args.path === "string") return lookupLabel(args.path).slice(0, MAX_LABEL);
  if (name === "list_api_routes") return "Looked for the right place in the app";
  if (name === "analyze") return `Added up ${typeof args.dataset === "string" ? args.dataset : "data"}${typeof args.groupBy === "string" ? ` by ${args.groupBy}` : ""}`.slice(0, MAX_LABEL);
  if (name === "qbo_api" && typeof args.method === "string" && args.method.toUpperCase() !== "GET") {
    return `Prepared: ${describeRequest({ method: "POST", path: "/api/qbo/api", body: args }).title}`.slice(0, MAX_LABEL);
  }
  if (name === "qbo_api") return "Read from QuickBooks";
  if (name === "api_write" && typeof args.path === "string") return `Prepared: ${titleFor(String(args.method ?? "POST"), args.path)}`.slice(0, MAX_LABEL);
  if (name === "api_write") return "Prepared a change";
  if (name === "prepare_payment") return "Prepared: payment";
  if (name === "prepare_journal") return "Prepared: journal";
  if (name === "prepare_project") return "Prepared: projects";
  if (name === "prepare_document") return `Prepared: ${typeof args.type === "string" ? args.type.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() : "document"}`.slice(0, MAX_LABEL);
  if (name === "ask_dyeing_agents") return `Asked ${(Array.isArray(args.tasks) ? args.tasks : []).map((t) => AGENTS[(t as { agent: AgentId })?.agent]?.name).filter(Boolean).join(" and ") || "the dye house agents"}`.slice(0, MAX_LABEL);
  if (name === "offer_message") return args.what === "alert" ? "Filled in an alert" : "Filled in an email schedule";
  if (name === "prepare_dyeing_change") return ({ move_batch: "Prepared: move a batch", save_job: "Looked for a way to save a job", plan_batches: "Prepared: plan batches", record_check: "Prepared: a check", order_chemicals: "Prepared: purchase order" } as Record<string, string>)[String(args.change)] ?? "Prepared a change";
  if (name === "bible") return "Checked how the app works";
  if (name === "whoami") return "Checked who you are";
  return name.slice(0, MAX_LABEL);
}

/**
 * Messages in order, with each proposal card placed after the last message stored before it
 * was made. A card is created while its turn runs, so it lands after that turn's answer and
 * before the next question, which is where a person expects to find it.
 */
export function toUiBlocks(rows: { message: unknown; createdAt?: Date | string }[], actions: (UiAction & { createdAt: Date | string })[] = []): UiBlock[] {
  const out: UiBlock[] = [];
  const pending = [...actions].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
  const flush = (before: number | null) => {
    while (pending.length && (before === null || +new Date(pending[0].createdAt) < before)) {
      const { createdAt: _c, ...a } = pending.shift()!;
      out.push({ kind: "action", ...a });
    }
  };
  for (const r of rows) {
    if (r.createdAt !== undefined) flush(+new Date(r.createdAt));
    const m = r.message as { role?: string; content?: unknown; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } | null;
    if (!m) continue;
    if (m.role === "report") { const p = REPORT_REQUEST.safeParse(m.content); if (p.success) out.push({ kind: "dyeing", request: p.data, ...(r.createdAt !== undefined ? { askedAt: new Date(r.createdAt).toISOString() } : {}) }); }
    else if (m.role === "user" && typeof m.content === "string") out.push({ kind: "user", text: m.content });
    else if (m.role === "assistant") {
      for (const c of m.tool_calls ?? []) if (c.function?.name) out.push({ kind: "tool", label: toolLabel(c.function.name, c.function.arguments) });
      if (typeof m.content === "string" && m.content.trim()) out.push({ kind: "assistant", text: m.content });
    }
  }
  flush(null);
  return out;
}

/**
 * What a proposed change reaches beyond the app's own records, for the card's warning line.
 * Derived from the stored request with the same rules the server checks, so the card cannot
 * say less than the request does.
 */
export function proposalReach(a: Pick<UiAction, "path" | "body">): { quickbooks: boolean; email: boolean } {
  const path = a.path.toLowerCase();
  if (path === "/api/qbo/api") {
    const qPath = String((a.body as { path?: unknown } | null)?.path ?? "").replace(/\/+$/, "");
    return { quickbooks: true, email: qPath.toLowerCase().endsWith("/send") };
  }
  return { quickbooks: isAccountingSystemWrite(path), email: isSensitiveRoute(path) };
}
