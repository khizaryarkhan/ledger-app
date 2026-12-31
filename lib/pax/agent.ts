// The conversation loop: send the history to the user's model, run whatever
// tools it asks for, feed the results back, and stop when it answers in words.
//
// The model client is injected, so the loop is proven in tests with a fake one
// and no network. Nothing here knows about HTTP, the database or the app's
// permissions — those live in the tool context it is given.

import { pickSaveable, type LookupRecord, type SaveableReport } from "@/lib/pax/saved-reports";
import type { McpContext } from "@/lib/mcp/server";
import { paxToolDefs, runPaxTool, type PaxToolEnv } from "./tools";
import { noteLabel } from "./ui-shape";
import { refusalCodeOf, usageOf, type StepTrace, type ToolTrace } from "./trace";
import { scrubModelNames } from "./identity";

export const MAX_STEPS = 6;
/** A conversation that may propose changes reads what it needs and then proposes, so it gets two more. The turn's time budget still applies. */
export const MAX_WRITE_STEPS = 8;
/** A model that asks for dozens of calls at once is looping; answer the first few, refuse the rest. */
export const MAX_CALLS_PER_STEP = 3;
/** Stop starting new work this long after a turn begins, so the turn can still be saved before the platform's own limit. */
export const TURN_BUDGET_MS = 100_000;
/** One call may take this long, and the last one started must still end before the route is cut off. */
const CALL_MS = 45_000, LAST_WORD_MS = 12_000;

const EMPTY_ANSWER = "I could not produce an answer. Try rephrasing the question.";
const OUT_OF_TIME = "I ran out of time before I could finish. Ask me to continue, or narrow the question.";
const STEP_LIMIT = "I reached my step limit before I could finish. Ask me to continue, or narrow the question.";

export interface ChatClient {
  chat: { completions: { create(body: Record<string, unknown>, opts?: { signal?: AbortSignal; timeout?: number; maxRetries?: number }): Promise<any> } };
}

/** An OpenAI-format message. Kept loose: it is stored and replayed as-is. */
export type ChatMessage = Record<string, any> & { role: "system" | "user" | "assistant" | "tool" };

export type AgentEvent =
  | { type: "tool"; name: string; args: Record<string, unknown> }
  | { type: "tool_done"; name: string; ok: boolean; summary: string }
  | { type: "text"; text: string };

export interface AgentResult {
  /** Only the messages this turn added — the caller stores them. */
  produced: ChatMessage[];
  finalText: string;
  steps: number;
  /** One line per lookup made, kept between messages so a follow-up is not blind. Never the data itself. */
  notes: string[];
  /** Numbers only (tokens, timings, tool names and outcomes): see lib/pax/trace.ts. */
  trace: StepTrace[];
  /** The Save offer for this answer: only when the data came from exactly one analyze lookup (see pickSaveable). */
  reports: SaveableReport[];
}

export type { SaveableReport };

/**
 * What an earlier turn contributes to a later one: the words only. Tool results
 * are never replayed. They were read under the access the user had THEN, so
 * replaying them after a demotion would hand the model data the user can no
 * longer see — and the model simply reads again, under today's access.
 */
export function textOnlyHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if ((m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim()) {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

const firstLine = (t: string): string => (t.split("\n", 1)[0] ?? "").slice(0, 100);

function safeArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

/** A lookup that changes nothing: safe to run alongside others. Proposals and anything unknown are not. */
export function isReadCall(name: string, rawArgs: string): boolean {
  if (name === "whoami" || name === "list_api_routes" || name === "api_get" || name === "analyze" || name === "bible" || name === "ask_dyeing_agents") return true;
  if (name === "qbo_api") {
    try { return String(JSON.parse(rawArgs || "{}")?.method ?? "GET").toUpperCase() === "GET"; } catch { return false; }
  }
  return false;
}

export async function runAgent(opts: {
  client: ChatClient;
  model: string;
  system: string;
  history: ChatMessage[];
  ctx: McpContext;
  emit: (e: AgentEvent) => void;
  maxSteps?: number;
  signal?: AbortSignal;
  /** Epoch ms after which no new step starts. */
  deadline?: number;
  /** What this conversation may use beyond the read tools. Decided by the server, never the model. */
  env?: PaxToolEnv;
  /** True for the built-in model: names of the model underneath are replaced in every answer (lib/pax/identity.ts). */
  hideModel?: boolean;
}): Promise<AgentResult> {
  const produced: ChatMessage[] = [];
  const notes: string[] = [];
  const trace: StepTrace[] = [];
  const lookups: LookupRecord[] = [];
  const env = opts.env ?? {};
  const tools = paxToolDefs(env);
  const maxSteps = opts.maxSteps ?? (env.canPropose ? MAX_WRITE_STEPS : MAX_STEPS);
  const deadline = opts.deadline ?? Date.now() + TURN_BUDGET_MS;

  const clean = (t: string): string => (opts.hideModel ? scrubModelNames(t) : t);

  /** Everything the figures in an answer may come from: what was looked up now, and what the user typed. */
  const material = () => [...opts.history.filter((m) => m.role === "user"), ...produced.filter((m) => m.role === "tool")].map((m) => String(m.content ?? "")).join("\n");
  const finish = (raw: string, steps: number): AgentResult => {
    const text = env.checkAnswer ? env.checkAnswer(clean(raw), material()) : clean(raw);
    produced.push({ role: "assistant", content: text });
    opts.emit({ type: "text", text });
    return { produced, finalText: text, steps, notes, trace, reports: pickSaveable(lookups) };
  };

  for (let step = 1; step <= maxSteps; step++) {
    if (opts.signal?.aborted) throw new Error("Cancelled.");
    if (Date.now() > deadline) return finish(OUT_OF_TIME, step - 1);

    const startedAt = Date.now();
    const res = await opts.client.chat.completions.create(
      {
        model: opts.model,
        messages: [{ role: "system", content: opts.system }, ...opts.history, ...produced],
        tools,
        tool_choice: "auto",
      },
      { signal: opts.signal, timeout: Math.max(5_000, Math.min(CALL_MS, deadline + LAST_WORD_MS - Date.now())) },
    );
    const msg = res?.choices?.[0]?.message;
    if (!msg) throw new Error("The model returned no answer.");
    const stepTrace: StepTrace = { n: step, ms: Date.now() - startedAt, ...usageOf(res), tools: [] };
    trace.push(stepTrace);

    // A provider that omits a call's id would get a reply nobody can match; give it one.
    const raw: any[] = Array.isArray(msg.tool_calls) ? msg.tool_calls.filter((c: any) => c?.function?.name) : [];
    const calls = raw.map((c, i) => ({ id: String(c.id || `call_${step}_${i}`), name: String(c.function.name), args: c.function.arguments ?? "{}" }));

    if (!calls.length) {
      return finish(typeof msg.content === "string" && msg.content.trim() ? msg.content : EMPTY_ANSWER, step);
    }

    produced.push({
      role: "assistant",
      content: typeof msg.content === "string" ? clean(msg.content) : (msg.content ?? null),
      tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })),
    });

    // Every tool call must be answered, or the next request is rejected by the API.
    // Consecutive read-only lookups run TOGETHER (a step of three lookups costs the slowest, not the sum);
    // anything that proposes a change runs alone and in order, because duplicate checks and the cap on
    // waiting cards depend on what came before it.
    let answer: string | null = null;
    const runCall = async (c: (typeof calls)[number]): Promise<ChatMessage> => {
      opts.emit({ type: "tool", name: c.name, args: safeArgs(c.args) });
      const toolStart = Date.now();
      const out = await runPaxTool(opts.ctx, c.name, c.args, env);
      const toolTrace: ToolTrace = { name: c.name, ok: out.ok, ms: Date.now() - toolStart, chars: out.text.length, ...(out.ok ? {} : { refusal: refusalCodeOf(c.name, out.text) }) };
      stepTrace.tools.push(toolTrace);
      opts.emit({ type: "tool_done", name: c.name, ok: out.ok, summary: firstLine(out.text) });
      lookups.push({ name: c.name, ok: out.ok, args: safeArgs(c.args) });
      if (out.final && calls.length === 1) answer = out.final;
      notes.push(`${noteLabel(c.name, c.args)} (${out.ok ? firstLine(out.text) : "refused or failed"})`);
      return { role: "tool", tool_call_id: c.id, content: out.text };
    };
    let i = 0;
    while (i < calls.length) {
      if (opts.signal?.aborted) throw new Error("Cancelled.");
      if (i >= MAX_CALLS_PER_STEP) {
        produced.push({ role: "tool", tool_call_id: calls[i].id, content: "Skipped: too many tool calls at once. Ask for fewer, one step at a time." });
        i++;
        continue;
      }
      if (!isReadCall(calls[i].name, calls[i].args)) { produced.push(await runCall(calls[i])); i++; continue; }
      let j = i;
      while (j < calls.length && j < MAX_CALLS_PER_STEP && isReadCall(calls[j].name, calls[j].args)) j++;
      const group = calls.slice(i, j);
      // Results are placed in the model's own order, whichever lookup finishes first.
      const results = await Promise.all(group.map((c) => runCall(c)));
      for (const m of results) produced.push(m);
      i = j;
    }
    if (answer !== null) return finish(answer, step);
  }

  return finish(STEP_LIMIT, maxSteps);
}
