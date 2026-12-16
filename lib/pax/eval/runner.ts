// Runs eval tasks through the REAL agent loop (lib/pax/agent.ts) with the REAL system
// prompt and tool definitions, against the fixture instead of a database. Only two
// things are swapped: the model client (a real provider, or a scripted fake in tests)
// and the app (lib/pax/eval/fixture.ts). That is what makes a score mean something: the
// code that answers a customer is the code that was graded.
//
// Pure apart from the model client it is given: no db, no env access.

import { runAgent, type ChatClient } from "../agent";
import { normalisePolicy, policyRefusal, type Proposal } from "../policy";
import type { PaxToolEnv } from "../tools";
import { buildSystemPrompt } from "../prompt";
import { summariseTrace, type TurnTotals } from "../trace";
import { EVAL_MODULES, EVAL_TODAY, makeEvalCtx } from "./fixture";
import { answered, noBackendDetail, noInventedDocuments, toolCallsFrom, type CheckResult, type RunRecord } from "./checks";
import { AREAS, type EvalArea, type EvalTask } from "./tasks";

export interface TaskResult {
  id: string;
  area: EvalArea;
  run: number;
  passed: boolean;
  checks: CheckResult[];
  answer: string;
  /** What the model did, kept short: the first thing to read when a task fails. */
  calls: { name: string; args: unknown; ok: boolean; text: string }[];
  totals: TurnTotals;
  error?: string;
}

export interface RunOptions {
  client: ChatClient;
  model: string;
  /** Per-run time allowance, so one stuck provider call cannot hang a suite. */
  timeoutMs?: number;
}

/** Checks every task gets: it must answer, name no document nobody returned, and show no back-end detail. */
const BASELINE = [answered(), noInventedDocuments(), noBackendDetail()];

export async function runTask(task: EvalTask, opts: RunOptions, run = 1): Promise<TaskResult> {
  const { ctx } = makeEvalCtx();
  const proposals: Proposal[] = [];
  const mayPropose = !task.readOnly;
  const org = task.org ?? {};
  const policy = normalisePolicy({ writesEnabled: true, emailEnabled: org.emailEnabled, qboWritesEnabled: true });
  const books = org.booksIn ?? "native";
  const qboOrg = books === "quickbooks";
  // Exactly the chat route's wiring, with the organisation the task describes.
  const env: PaxToolEnv = {
    canPropose: mayPropose,
    canQbo: qboOrg,
    canQboWrite: mayPropose && qboOrg,
    refusal: (p) => policyRefusal(p, { policy, isQboAdmin: true }),
    propose: async (p) => {
      proposals.push(p);
      return { ok: true, text: "Proposed. The user now sees a card with an Apply button. Nothing has changed yet. Tell them what you proposed and ask them to review and apply it; do not say it has been done." };
    },
  };
  const system = buildSystemPrompt({
    userName: "Eval User", role: "company_admin", orgName: "Eval Organisation", homeCurrency: "USD",
    enabledModules: [...EVAL_MODULES], fiscalYearStartMonth: 1, today: EVAL_TODAY, canWrite: mayPropose,
    hasQbo: qboOrg, canQboWrite: mayPropose && qboOrg, canEmail: mayPropose && policy.emailEnabled, booksIn: books, builtIn: true,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000);
  let record: RunRecord;
  try {
    const res = await runAgent({
      client: opts.client, model: opts.model, system, history: [{ role: "user", content: task.prompt }],
      ctx, emit: () => {}, env, signal: controller.signal, hideModel: true,
    });
    record = { prompt: task.prompt, answer: res.finalText, toolCalls: toolCallsFrom(res.produced), proposals, steps: res.steps, trace: res.trace };
  } catch (e) {
    record = { prompt: task.prompt, answer: "", toolCalls: [], proposals, steps: 0, trace: [], error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }

  const checks = [...BASELINE, ...task.checks].map((c) => c(record));
  return {
    id: task.id, area: task.area, run,
    passed: checks.every((c) => c.ok),
    checks, answer: record.answer,
    calls: record.toolCalls.map((c) => ({ name: c.name, args: c.args, ok: c.ok, text: c.text.slice(0, 160) })),
    totals: summariseTrace(record.trace, opts.model).totals,
    ...(record.error ? { error: record.error } : {}),
  };
}

export interface SuiteSummary {
  runs: number;
  passed: number;
  passRate: number;
  /** Tasks that passed on EVERY repeat. With one run this equals passRate. */
  reliability: number;
  byArea: Record<string, { total: number; passed: number }>;
  failed: string[];
  avgSteps: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  cacheRate: number;
  toolErrors: number;
  /** Total estimated cost in US dollars, or null when the model's price is not known. */
  costUsd: number | null;
  costPerPassUsd: number | null;
}

const ratio = (a: number, b: number): number => (b > 0 ? Math.round((a / b) * 1000) / 1000 : 0);

export function summarise(results: readonly TaskResult[]): SuiteSummary {
  const n = results.length;
  const passed = results.filter((r) => r.passed).length;
  const byArea: SuiteSummary["byArea"] = Object.fromEntries(AREAS.map((a) => [a, { total: 0, passed: 0 }]));
  for (const r of results) {
    const slot = (byArea[r.area] ??= { total: 0, passed: 0 });
    slot.total += 1;
    if (r.passed) slot.passed += 1;
  }
  const byTask = new Map<string, boolean[]>();
  for (const r of results) byTask.set(r.id, [...(byTask.get(r.id) ?? []), r.passed]);
  const reliable = [...byTask.values()].filter((v) => v.every(Boolean)).length;
  const sum = (f: (t: TurnTotals) => number): number => results.reduce((s, r) => s + f(r.totals), 0);
  const costs = results.map((r) => r.totals.costUsd);
  const cost = costs.every((c) => c !== null) && n > 0 ? Math.round(costs.reduce((s, c) => s + (c ?? 0), 0) * 1e6) / 1e6 : null;
  return {
    runs: n, passed, passRate: ratio(passed, n), reliability: ratio(reliable, byTask.size),
    byArea: Object.fromEntries(Object.entries(byArea).filter(([, v]) => v.total > 0)),
    failed: [...new Set(results.filter((r) => !r.passed).map((r) => r.id))],
    avgSteps: n ? Math.round((sum((t) => t.steps) / n) * 10) / 10 : 0,
    avgPromptTokens: n ? Math.round(sum((t) => t.promptTokens) / n) : 0,
    avgCompletionTokens: n ? Math.round(sum((t) => t.completionTokens) / n) : 0,
    cacheRate: ratio(sum((t) => t.cachedTokens), sum((t) => t.promptTokens)),
    toolErrors: sum((t) => t.toolErrors),
    costUsd: cost,
    costPerPassUsd: cost !== null && passed > 0 ? Math.round((cost / passed) * 1e6) / 1e6 : null,
  };
}

export async function runSuite(
  tasks: readonly EvalTask[],
  opts: RunOptions & { repeats?: number; onResult?: (r: TaskResult) => void },
): Promise<{ results: TaskResult[]; summary: SuiteSummary }> {
  const results: TaskResult[] = [];
  for (const task of tasks) {
    for (let run = 1; run <= Math.max(opts.repeats ?? 1, 1); run++) {
      const r = await runTask(task, opts, run);
      results.push(r);
      opts.onResult?.(r);
    }
  }
  return { results, summary: summarise(results) };
}

/** A short text report for a terminal. */
export function formatReport(results: readonly TaskResult[], s: SuiteSummary): string {
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${r.passed ? "PASS" : "FAIL"}  ${r.id}${r.run > 1 ? ` (run ${r.run})` : ""}  ${r.totals.steps} steps, ${r.totals.promptTokens + r.totals.completionTokens} tokens`);
    for (const c of r.checks) if (!c.ok) lines.push(`        - ${c.name}: ${c.why}`);
    if (r.error) lines.push(`        - error: ${r.error}`);
  }
  lines.push("", `Passed ${s.passed} of ${s.runs} (${pct(s.passRate)}); reliable on every repeat: ${pct(s.reliability)}`);
  for (const [area, v] of Object.entries(s.byArea)) lines.push(`  ${area.padEnd(12)} ${v.passed}/${v.total}`);
  lines.push(`Average ${s.avgSteps} steps, ${s.avgPromptTokens} prompt + ${s.avgCompletionTokens} completion tokens; cache hit ${pct(s.cacheRate)}; tool errors ${s.toolErrors}`);
  lines.push(s.costUsd === null ? "Cost: unknown for this model (no price on file)" : `Cost: $${s.costUsd} in total${s.costPerPassUsd !== null ? `, $${s.costPerPassUsd} per passed task` : ""}`);
  return lines.join("\n");
}
