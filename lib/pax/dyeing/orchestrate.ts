/**
 * Running the agents. The orchestrator (the PAX conversation) hands out tasks; each goes to a small model run of its own that knows one job
 * and holds one tool. Tasks of one call run side by side. A task that fails is reported as failed, never dropped. Knows nothing about HTTP or
 * the database: the model client and `ask` are given, so all of it is tested without either.
 */

import type { ChatClient, ChatMessage } from "@/lib/pax/agent";
import { AGENTS, ASK, agentPrompt, datasetsOf, isLiveAgent, reportTool } from "@/lib/pax/dyeing/agents";
import { REPORT_REQUEST, type AgentId, type ReportRequest } from "@/lib/pax/dyeing/catalog";
import { reportText, type Report } from "@/lib/pax/dyeing/engine";
import { keepTraceable, unknownFigures } from "@/lib/pax/dyeing/figures";
import { usageOf, type StepTrace } from "@/lib/pax/trace";

export const MAX_TASKS = 4;
/** A stuck call is given up on and tried once more: people are waiting. */
const CALL_MS = 20_000;
const MAX_AGENT_STEPS = 5, MAX_REPORTS = 3;

export type AskReport = (agent: AgentId, request: ReportRequest) => Promise<{ ok: true; report: Report } | { ok: false; error: string }>;
export type AgentAnswer = { agent: AgentId; question: string; ok: boolean; text: string; reports: Report[]; material: string };
export type OrchestraEvent = { type: "agent"; agent: string; name: string; question: string } | { type: "dyeing_report"; report: Report } | { type: "agent_failed"; name: string; why: string };

export type Orchestra = {
  client: ChatClient; model: string; today: string; ask: AskReport; emit: (e: OrchestraEvent) => void; signal?: AbortSignal;
  /** Reports already shown in this conversation, oldest first. */
  shown: ReportRequest[]; /** Epoch ms by which the agents must be done, so there is time left to answer. */ deadline?: number; trace: StepTrace[]; question: string;
};

async function runOne(o: Orchestra, agent: AgentId, question: string, shown: readonly ReportRequest[]): Promise<AgentAnswer> {
  const tool = reportTool(agent), messages: ChatMessage[] = [{ role: "system", content: agentPrompt(agent, o.today, shown.slice(-3)) }, { role: "user", content: question }];
  const reports: Report[] = [], material: string[] = [question, o.question, o.today];
  const done = (ok: boolean, text: string): AgentAnswer => ({ agent, question, ok, text, reports, material: material.join("\n") });
  let refused = "", rewritten = false;
  for (let step = 1; step <= MAX_AGENT_STEPS; step++) {
    const at = Date.now(), left = (o.deadline ?? Infinity) - at;
    if (left < 2_000) return done(reports.length > 0, reports.length ? "The report is above. There was no time left to describe it." : "It ran out of time.");
    const res = await o.client.chat.completions.create({ model: o.model, messages, tools: [tool], tool_choice: rewritten || step === MAX_AGENT_STEPS || reports.length >= MAX_REPORTS ? "none" : "auto" }, { signal: o.signal, timeout: Math.min(CALL_MS, left), maxRetries: left > 2 * CALL_MS ? 1 : 0 });
    const msg = res?.choices?.[0]?.message;
    if (!msg) throw new Error("The model returned no answer.");
    const t: StepTrace = { n: o.trace.length + 1, ms: Date.now() - at, ...usageOf(res), tools: [] };
    o.trace.push(t);
    const calls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).filter((c: any) => c?.function?.name).slice(0, MAX_REPORTS);
    if (!calls.length) {
      const text = String(msg.content ?? "").trim();
      if (!reports.length) {
        if (text.startsWith(ASK)) return done(true, text.slice(ASK.length).trim());
        // Without a report there is no figure to stand on, so nothing it says about figures is passed on.
        return done(false, refused || (text && !/\d/.test(text) ? text.replace(/^NOT AVAILABLE:\s*/i, "") : "It gave no report to back up its answer."));
      }
      const loose = unknownFigures(text, material.join("\n"));
      if (loose.length && !rewritten && step < MAX_AGENT_STEPS) {
        // One chance to say it with the report's own figures before the sentence is taken out.
        rewritten = true;
        messages.push({ role: "assistant", content: text }, { role: "user", content: `These figures are not in the report: ${[...new Set(loose)].join(", ")}. Write the answer again without them, using only the report's own figures. Reply with the answer alone.` });
        continue;
      }
      return done(true, keepTraceable(text || "The report is above.", material.join("\n")).text);
    }
    messages.push({ role: "assistant", content: msg.content ?? null, tool_calls: calls.map((c: any, i: number) => ({ id: String(c.id || `r${step}_${i}`), type: "function", function: { name: c.function.name, arguments: c.function.arguments ?? "{}" } })) });
    const outs = await Promise.all(calls.map(async (c: any) => {
      const began = Date.now();
      let raw: unknown = null;
      try { raw = JSON.parse(c.function.arguments || "{}"); } catch { /* refused below */ }
      const p = REPORT_REQUEST.safeParse(raw);
      const bad = p.success === false ? p.error.issues[0]?.message ?? "That request cannot be read." : !datasetsOf(agent).includes(p.data.dataset) ? "That is another agent's work." : null;
      const got = bad ? { ok: false as const, error: bad } : await o.ask(agent, (p as { data: ReportRequest }).data);
      t.tools.push({ name: `report:${agent}`, ok: got.ok, ms: Date.now() - began, chars: 0 });
      return got;
    }));
    outs.forEach((got, i) => {
      let content: string;
      if (got.ok) { reports.push(got.report); o.emit({ type: "dyeing_report", report: got.report }); content = reportText(got.report); material.push(content); }
      else { refused = got.error; content = `Refused: ${got.error}`; }
      messages.push({ role: "tool", tool_call_id: String(calls[i].id || `r${step}_${i}`), content });
    });
  }
  return done(reports.length > 0, reports.length ? "The report is above." : refused || "It could not finish.");
}

export type AskOutcome = { ok: boolean; text: string; /** Given to the user as it is, with no second pass, when one agent answered everything. */ final?: string; answers: AgentAnswer[] };

/** Everything the orchestrator asked for in one go. */
export async function askAgents(o: Orchestra, raw: unknown): Promise<AskOutcome> {
  const tasks = (Array.isArray((raw as { tasks?: unknown })?.tasks) ? (raw as { tasks: unknown[] }).tasks : []) as { agent?: unknown; question?: unknown }[];
  const good = tasks.filter((t): t is { agent: AgentId; question: string } => isLiveAgent(t?.agent) && typeof t?.question === "string" && !!t.question.trim());
  if (!good.length || good.length !== tasks.length || tasks.length > MAX_TASKS) return { ok: false, text: `Refused: give 1 to ${MAX_TASKS} tasks, each with an agent and a question.`, answers: [] };
  const shown = [...o.shown];
  const answers = await Promise.all(good.map(async t => {
    o.emit({ type: "agent", agent: t.agent, name: AGENTS[t.agent].name, question: t.question });
    try { return await runOne(o, t.agent, t.question.trim().slice(0, 1000), shown); }
    catch (e) {
      if (o.signal?.aborted) throw e;
      console.error(`[pax-dyeing] the ${t.agent} agent failed:`, e);
      return { agent: t.agent, question: t.question, ok: false, text: "Something went wrong while it was working.", reports: [], material: "" } as AgentAnswer;
    }
  }));
  for (const a of answers) { o.shown.push(...a.reports.map(r => r.request)); if (!a.ok) o.emit({ type: "agent_failed", name: AGENTS[a.agent].name, why: a.text }); }
  const text = answers.map(a => `${AGENTS[a.agent].name} agent ${a.ok ? "answered" : "COULD NOT ANSWER"}: ${a.text}${a.reports.map(r => `\n${reportText(r, 12)}`).join("")}`).join("\n\n");
  return { ok: answers.some(a => a.ok), text, answers, ...(answers.length === 1 && answers[0].ok && (raw as { complete?: unknown }).complete === true ? { final: answers[0].text } : {}) };
}

/** Parts nobody could answer, added to the reply in our own words so that a gap is never silent. */
export function missingParts(answers: readonly AgentAnswer[], reply: string): string {
  const gone = answers.filter(a => !a.ok && !reply.includes(a.text));
  return gone.length ? `${reply}\n\n${gone.map(a => `**Not included, ${AGENTS[a.agent].name}:** ${a.text}`).join("\n")}` : reply;
}
