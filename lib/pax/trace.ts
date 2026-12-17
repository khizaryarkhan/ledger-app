// A trace is the numbers behind one PAX Console answer: how many model calls it took,
// how many tokens, how long, which tools ran and whether they worked. It never holds
// the question, the answer or anything a tool returned, only counts, timings and tool
// names, so it is safe to keep next to the audit log.
//
// Why it exists: nobody can say a model, a prompt or a skill is better without
// numbers. The same shape is produced by the live chat route and by the offline eval
// runner (evals/), so an eval run and a real day of use are measured the same way.
//
// Pure: no db, no network.

/**
 * Why a tool call did not give the user what they asked for: a CLOSED list, never text. Counting these per
 * organisation and week is how "what do people ask for that the console cannot do" gets answered, without ever
 * keeping a question or a figure.
 */
export type RefusalCode = "unknown_dataset" | "bad_definition" | "bad_grouping" | "bad_range" | "role" | "module" | "refused" | "failed";

export interface ToolTrace {
  name: string;
  ok: boolean;
  ms: number;
  /** Size of the result handed to the model, in characters. */
  chars: number;
  /** Set only when the call was refused or failed. */
  refusal?: RefusalCode;
}

/**
 * Sort a failed tool result into a closed code. Reads the wording the app and the tool layer actually produce
 * (pinned in tests/pax-gaps.test.ts against the real analyze schema), and anything unfamiliar is "failed".
 */
export function refusalCodeOf(tool: string, result: string): RefusalCode {
  if (/^Refused:/.test(result)) return "refused";
  if (tool === "analyze") {
    if (/Expected 'receivables'/.test(result)) return "unknown_dataset";
    if (/groupBy is one of/.test(result)) return "bad_grouping";
    if (/Ask for at most|from must not be after/.test(result)) return "bad_range";
    if (/not available to collectors/.test(result)) return "role";
    if (/not enabled|does not include|module/i.test(result)) return "module";
    if (/^HTTP 4\d\d/.test(result)) return "bad_definition";
  }
  return "failed";
}

/** How many calls were refused for each reason in one turn. Empty when nothing was. */
export function refusalCounts(steps: readonly StepTrace[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of steps) for (const t of s.tools) if (!t.ok) out[t.refusal ?? "failed"] = (out[t.refusal ?? "failed"] ?? 0) + 1;
  return out;
}

export interface StepTrace {
  n: number;
  /** Time the model call took. */
  ms: number;
  promptTokens: number;
  completionTokens: number;
  /** Prompt tokens the provider served from its cache (0 when it does not say). */
  cachedTokens: number;
  tools: ToolTrace[];
}

export interface TurnTotals {
  steps: number;
  modelCalls: number;
  toolCalls: number;
  toolErrors: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  /** Share of prompt tokens served from cache, 0..1. */
  cacheRate: number;
  modelMs: number;
  toolMs: number;
  /** Estimated cost in US dollars, or null when the model's price is not known. */
  costUsd: number | null;
}

export interface TurnTrace {
  steps: StepTrace[];
  totals: TurnTotals;
}

/** US dollars per million tokens: fresh input, cached input, output. */
export interface Price { input: number; cached: number; output: number }

/**
 * Fireworks list prices, read from fireworks.ai/pricing on 2026-12-15. A model not listed
 * has no cost figure (null), never a guess. Update this table when the prices change.
 */
const PRICES: readonly { match: RegExp; price: Price }[] = [
  { match: /deepseek-v4p1-flash-1214/, price: { input: 0.15, cached: 0.003, output: 0.6 } },
  { match: /deepseek-v4p1-flash/, price: { input: 0.3, cached: 0.006, output: 1.2 } },
  { match: /glm-5p3-flash/, price: { input: 0.15, cached: 0.03, output: 0.5 } },
  { match: /glm-5p3/, price: { input: 1.4, cached: 0.26, output: 4.4 } },
];

export function priceFor(model: string | null | undefined): Price | null {
  if (!model) return null;
  return PRICES.find((p) => p.match.test(model))?.price ?? null;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * Read token counts from a chat-completions response. Providers differ in how they
 * report the cached part, so each known spelling is tried; absent means 0.
 */
export function usageOf(res: unknown): { promptTokens: number; completionTokens: number; cachedTokens: number } {
  const u = (res as { usage?: Record<string, any> } | null | undefined)?.usage ?? {};
  const cached = num(u.prompt_tokens_details?.cached_tokens) || num(u.cached_tokens) || num(u.prompt_cache_hit_tokens);
  const prompt = num(u.prompt_tokens);
  return { promptTokens: prompt, completionTokens: num(u.completion_tokens), cachedTokens: Math.min(cached, prompt) };
}

export function costOf(t: { promptTokens: number; completionTokens: number; cachedTokens: number }, price: Price | null): number | null {
  if (!price) return null;
  const fresh = Math.max(t.promptTokens - t.cachedTokens, 0);
  const usd = (fresh * price.input + t.cachedTokens * price.cached + t.completionTokens * price.output) / 1_000_000;
  return Math.round(usd * 1e8) / 1e8;
}

export function summariseTrace(steps: readonly StepTrace[], model?: string | null): TurnTrace {
  let promptTokens = 0, completionTokens = 0, cachedTokens = 0, modelMs = 0, toolMs = 0, toolCalls = 0, toolErrors = 0;
  for (const s of steps) {
    promptTokens += s.promptTokens;
    completionTokens += s.completionTokens;
    cachedTokens += s.cachedTokens;
    modelMs += s.ms;
    for (const t of s.tools) {
      toolCalls += 1;
      toolMs += t.ms;
      if (!t.ok) toolErrors += 1;
    }
  }
  const totals: TurnTotals = {
    steps: steps.length,
    modelCalls: steps.length,
    toolCalls,
    toolErrors,
    promptTokens,
    completionTokens,
    cachedTokens,
    cacheRate: promptTokens > 0 ? Math.round((cachedTokens / promptTokens) * 1000) / 1000 : 0,
    modelMs,
    toolMs,
    costUsd: costOf({ promptTokens, completionTokens, cachedTokens }, priceFor(model)),
  };
  return { steps: [...steps], totals };
}

/**
 * The part of a trace that is kept in the audit log: totals and the tool sequence, no
 * per-step detail beyond names. Small and bounded.
 */
export function auditMeta(trace: TurnTrace, extra: { model: string; provider: string; source: string; outcome: string }): Record<string, unknown> {
  const refusals = refusalCounts(trace.steps);
  return {
    via: "pax_console",
    ...extra,
    ...trace.totals,
    tools: trace.steps.flatMap((s) => s.tools.map((t) => (t.ok ? t.name : `${t.name}:failed`))).slice(0, 40),
    // Closed codes and counts only: the capability-gap signal (what could not be done), never what was asked.
    ...(Object.keys(refusals).length ? { refusals } : {}),
  };
}
