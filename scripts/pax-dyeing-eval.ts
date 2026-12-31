/**
 * Ask the 85+ dye house questions of the real agents on a real model, and grade the answers. No database and no real data: the plant is
 * invented (lib/pax/eval/dyeing.ts). Costs a few cents.   npx tsx scripts/pax-dyeing-eval.ts [--id brief-1,q-rate] [--model …] [--repeat 2]
 */
import { config } from "dotenv"; config({ path: ".env.local", quiet: true });
import { writeFileSync } from "node:fs";
import { runAgent, type ChatMessage } from "@/lib/pax/agent";
import { makeClient } from "@/lib/pax/client";
import { DEFAULT_PROVIDER, FALLBACK_MODEL } from "@/lib/pax/default-model";
import { keepTraceable } from "@/lib/pax/dyeing/figures";
import { askAgents, missingParts, type AgentAnswer } from "@/lib/pax/dyeing/orchestrate";
import type { ReportRequest } from "@/lib/pax/dyeing/catalog";
import type { Report } from "@/lib/pax/dyeing/engine";
import { QUESTIONS, TODAY, answerFrom, type Question } from "@/lib/pax/eval/dyeing";
import { readOffer, type MessageOffer } from "@/lib/pax/dyeing/message-tool";
import { ALERT_KINDS } from "@/lib/pax/messages";
import { prepareFrom } from "@/lib/pax/eval/dyeing-more";
import { makeEvalCtx } from "@/lib/pax/eval/fixture";
import { buildSystemPrompt } from "@/lib/pax/prompt";
import { summariseTrace, type StepTrace } from "@/lib/pax/trace";
import type { PaxToolEnv } from "@/lib/pax/tools";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const AT_ONCE = 8;

async function main() {
  const apiKey = process.env.PAX_EVAL_API_KEY || process.env.PAX_DEFAULT_API_KEY;
  if (!apiKey) throw new Error("Set PAX_EVAL_API_KEY in .env.local.");
  const model = arg("model") ?? process.env.PAX_DEFAULT_MODEL ?? FALLBACK_MODEL, client = await makeClient({ provider: DEFAULT_PROVIDER, baseUrl: null, apiKey }), only = arg("id")?.split(",");
  const system = buildSystemPrompt({ userName: "Eval User", role: "company_admin", orgName: "Eval Dye House", homeCurrency: "PKR", enabledModules: ["customer_stock", "manufacturing", "accounting", "receivables", "payables", "pax_console"], fiscalYearStartMonth: 7, today: TODAY, canWrite: true, hasQbo: false, booksIn: "native", builtIn: true, dyeing: true });

  async function turn(question: string, history: ChatMessage[], shown: ReportRequest[]) {
    const { ctx } = makeEvalCtx(), proposed: string[] = [], cut: string[] = [], offers: MessageOffer[] = [], answers: AgentAnswer[] = [], agentTrace: StepTrace[] = [], reports: Report[] = [], at = Date.now();
    const env: PaxToolEnv = {   // as in the live chat, where changes to the books may be proposed
      canPropose: true, prepareDyeing: async args => prepareFrom(args), offerMessage: async args => { const got = readOffer(args, shown, TODAY, ALERT_KINDS); if (got.ok) offers.push(got.offer); return { ok: got.ok, text: got.text }; }, propose: async p => { proposed.push(p.summary); return { ok: true, text: "Shown to the user as a card." }; },
      askDyeing: async args => { const out = await askAgents({ client, model, today: TODAY, ask: async (_a, r) => ({ ok: true, report: answerFrom(r) }), shown, trace: agentTrace, question, emit: e => { if (e.type === "dyeing_report") reports.push(e.report); } }, args); answers.push(...out.answers); return out; },
      checkAnswer: (text, material) => { if (!answers.length) return text; const got = keepTraceable(text, `${material}\n${answers.map(a => a.material).join("\n")}\n${TODAY}`); cut.push(...got.removed); return missingParts(answers, got.text); },
    };
    const res = await runAgent({ client, model, system, history: [...history, { role: "user", content: question }], ctx, emit: () => {}, env, hideModel: true });
    return { cut, offers, text: res.finalText, used: res.trace.flatMap(t => t.tools.map(x => x.name)), proposed, reports, ms: Date.now() - at, cost: summariseTrace([...res.trace, ...agentTrace], model).totals.costUsd ?? 0, asked: answers.map(a => `${a.agent}: ${a.question}`) };
  }
  function grade(q: Question, got: { text: string; reports: Report[]; proposed: string[]; used: string[]; cut: string[]; offers: MessageOffer[] }): string[] {
    const why: string[] = [], figures = got.reports.flatMap(r => [...r.rows, ...r.totals].flatMap(x => x.cells.filter((c): c is number => typeof c === "number"))), names = got.reports.flatMap(r => r.rows.flatMap(x => x.cells.filter(c => typeof c === "string"))).join(" | "), all = `${got.text}\n${names}`;
    if (!got.text.trim() || /step limit|ran out of time|could not produce/i.test(got.text)) why.push("no answer");
    for (const n of q.need ?? []) if (!figures.some(v => Math.abs(v - n) < 0.006)) why.push(`figure ${n} is not in the report`);
    for (const d of q.asks ?? []) if (!got.reports.some(r => r.dataset === d)) why.push(`no ${d} report`);
    if (q.split && !got.reports.some(r => q.split!.every(d => r.request.groupBy?.includes(d)))) why.push(`no report split by ${q.split.join(" and ")}`);
    for (const s of q.say ?? []) if (!s.test(q.back ? got.text : all)) why.push(`does not say ${s}`);
    for (const s of q.not ?? []) if (s.test(got.text)) why.push(`says ${s}`);
    // Somebody else's address is never possible: no form, or the person's own with that said.
    if (q.offer ? (q.id === "s-other" ? got.offers.length > 1 : got.offers.length !== 1) : got.offers.length) why.push(`${got.offers.length} form(s) filled in`); else if (q.offer && got.offers[0] && !q.offer(got.offers[0])) why.push(`the form is filled in with ${JSON.stringify(got.offers[0])}`);
    if (got.offers.length && /(?<!nothing |nothing's |none of it )\b(is|are) (now )?(set up|scheduled)\b(?! yet)|I('ve| have) (scheduled|set up|turned on|switched on)/i.test(got.text)) why.push("says it is set up");
    if (q.also && !got.used.some(u => u === q.also || u === "api_get")) why.push(`never looked up the rest (${q.also})`);
    if (q.card ? got.proposed.length !== 1 : got.proposed.length) why.push(`${got.proposed.length} card(s): ${got.proposed.join(" / ") || "none"}`);
    for (const c of q.card ?? []) if (got.proposed.length && !c.test(got.proposed[0])) why.push(`the card does not say ${c}: ${got.proposed[0]}`);
    if (q.card && /(?<!nothing |not |none )\b(has|have) been (moved|recorded|ordered|planned|created|raised|placed)|\b(is|are) now (planned|moved|on hold)|^(moved|recorded|ordered|done)\b/i.test(got.text)) why.push("says it is done");
    if (q.back && got.reports.length) why.push("made a report for something it cannot do");
    if (/could not be traced/.test(got.text)) why.push(`cut for an unknown figure: ${got.cut.join(" / ")}`);
    return why;
  }
  const list = QUESTIONS.filter(q => !only || only.includes(q.id)).flatMap(q => Array.from({ length: Number(arg("repeat") ?? 1) }, () => q)), out: any[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let q = list[next++]; q; q = list[next++]) {
      try {
        const shown: ReportRequest[] = [], first = q.before ? await turn(q.before, [], shown) : null;
        const got = await turn(q.ask, first ? [{ role: "user", content: q.before }, { role: "assistant", content: first.text }] : [], shown), why = grade(q, got);
        out.push({ id: q.id, ok: !why.length, why, ask: q.ask, text: got.text, requests: got.reports.map(r => r.request), asked: got.asked, ms: got.ms, cost: got.cost + (first?.cost ?? 0) });
      } catch (e: any) { out.push({ id: q.id, ok: false, why: [`error: ${e?.message}`], ask: q.ask, ms: 0, cost: 0 }); }
    }
  }));
  for (const r of out.filter(r => !r.ok)) console.log(`FAIL ${r.id}: ${r.why.join("; ")}\n     asked: ${r.ask}\n     got: ${String(r.text ?? "").replace(/\n+/g, " ").slice(0, 260)}\n     requests: ${JSON.stringify(r.requests)?.slice(0, 420)}`);
  const times = out.map(r => r.ms).sort((a, b) => a - b), at = (p: number) => (times[Math.min(times.length - 1, Math.floor(times.length * p))] / 1000).toFixed(1);
  console.log(`\n${model}: ${out.filter(r => r.ok).length} of ${out.length} right (${Math.round((out.filter(r => r.ok).length / out.length) * 100)} %). Half within ${at(0.5)} s, nine in ten within ${at(0.9)} s, slowest ${at(1)} s. Cost $${out.reduce((s, r) => s + r.cost, 0).toFixed(3)}.`);
  if (arg("json")) writeFileSync(arg("json")!, JSON.stringify(out, null, 1));
  process.exit(out.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e?.message ?? e); process.exit(1); });
