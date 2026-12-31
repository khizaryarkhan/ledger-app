/**
 * Do PAX Intelligence's reports equal the screens? Read-only, on any organisation: every figure is worked out both ways and compared exactly.
 *   npx tsx scripts/pax-dyeing-parity.ts <organisation name starts with> [--env .env.production.vercel] [--from 2026-01-01]
 */
import { config } from "dotenv"; import { loadEnvConfig } from "@next/env";
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
if (arg("env")) { const v = config({ path: arg("env"), quiet: true, processEnv: {} as any }).parsed!; process.env.DATABASE_URL = v.DATABASE_URL_UNPOOLED || v.DATABASE_URL; } else loadEnvConfig(process.cwd(), true);
(async () => {
  const { db } = await import("../db"), { sql } = await import("drizzle-orm"), { readFacts } = await import("../lib/pax/dyeing/facts-server"), { buildReport } = await import("../lib/pax/dyeing/engine");
  const { loadReports } = await import("../lib/dyeing/reports-server"), { lateForecast } = await import("../lib/dyeing/late-server"), { jobBoard } = await import("../lib/dyeing/job-flow-server"), { reorderSuggestions } = await import("../lib/inventory/reorder-server");
  const [org] = (await db.execute(sql`select id, name, currency from organisations where name ilike ${`${process.argv[2]}%`} order by name limit 1`)).rows as any[];
  if (!org) throw new Error("No such organisation.");
  const today = new Date().toISOString().slice(0, 10), from = arg("from") ?? `${today.slice(0, 4)}-01-01`, input = { orgId: org.id, from, to: today, today, tz: 0 };
  let bad = 0, n = 0;
  const same = (what: string, a: unknown, b: unknown) => { n++; const eq = a === b || (a == null && b == null) || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 0.005); if (!eq) { bad++; console.log(`DIFFERENT  ${what}: PAX ${a}, screen ${b}`); } };
  const report = async (dataset: any, groupBy: string[], measures: string[]) => { const f = await readFacts(dataset, input); return buildReport({ request: { dataset, groupBy, measures, limit: 100, view: groupBy.length ? "table" : "kpi" }, facts: f.facts, from, to: today, canSeeCost: true, currency: org.currency, refreshedAt: "" }); };
  const cell = (r: any, name: string | null, key: string) => (name == null ? r.rows[0] : r.rows.find((x: any) => x.cells[0] === name))?.cells[r.columns.findIndex((c: any) => c.key === key)];

  const screen = await loadReports(org.id, from, today);
  const m = await report("batches", ["machine"], ["batches", "kg_in", "kg_out", "loss", "loss_pct", "hours", "per_hour", "dye_cost", "run_cost"]);
  for (const g of screen.machines) for (const [k, v] of [["batches", g.loads], ["kg_in", g.inQty], ["kg_out", g.outQty], ["loss", g.lossQty], ["loss_pct", g.lossPct], ["hours", g.hours], ["per_hour", g.throughput]] as const) same(`batches, ${g.label}, ${k}`, cell(m, g.label, k), v);
  for (const g of screen.machines) if (g.ingredientCost) same(`batches, ${g.label}, dye_cost`, cell(m, g.label, "dye_cost"), g.ingredientCost);
  const c = await report("batches", ["customer"], ["batches", "kg_out"]);
  for (const g of screen.customers) if (g.label !== "Our own stock") same(`batches, ${g.label}`, cell(c, g.label, "kg_out"), g.outQty);
  const rd = await report("redyes", [], ["redyes", "first_time", "redye_pct", "cost"]);
  same("re-dyes", cell(rd, null, "redyes"), screen.overall.reruns); same("first-time", cell(rd, null, "first_time"), screen.overall.firstTime); same("re-dye %", cell(rd, null, "redye_pct"), screen.overall.rerunPct);
  if (screen.reworkCost.redo.batches) same("cost of re-dyeing", cell(rd, null, "cost"), screen.reworkCost.redo.cost);
  const cause = await report("redyes", ["cause"], ["redyes"]); for (const x of screen.reasons) same(`re-dyes, ${x.label}`, cell(cause, x.label, "redyes"), x.loads);
  const rf = await report("rft", [], ["judged", "right", "rft_pct"]); same("right first time, judged", cell(rf, null, "judged"), screen.rft.overall.judged); same("right first time %", cell(rf, null, "rft_pct"), screen.rft.overall.rftPct);
  for (const s of screen.rft.shades) { const by = await report("rft", ["shade"], ["judged", "right"]); same(`right first time, ${s.label}`, cell(by, s.label, "right"), s.right); break; }
  const late = await lateForecast(org.id, today, 0), lr = await report("at_risk", ["status"], ["jobs"]);
  for (const [k, l] of [["will", "Will miss its date"], ["late", "Late already"], ["tight", "No day to spare"], ["ok", "On time"]]) { const want = late.jobs.filter(j => j.status === k).length; same(`at risk, ${l}`, cell(lr, l, "jobs") ?? 0, want); }
  const board = await jobBoard(org.id, false), pr = await report("progress", [], ["lots", "kg"]); same("open dye lots", cell(pr, null, "lots"), board.jobs.length); same("open kg", cell(pr, null, "kg") ?? 0, board.jobs.reduce((s, j) => s + j.kg, 0));
  const re = await reorderSuggestions([org.id]), rr = await report("reorder", [], ["items"]); same("to reorder", cell(rr, null, "items"), re.totals.items);
  // Chemicals: what PAX calls the actual cost must be what the batches were charged.
  const use = await report("consumption", [], ["standard", "actual", "variance", "cost"]);
  const [{ cost }] = (await db.execute(sql`select coalesce(sum(ingredient_cost),0)::float8 as cost from process_batches where org_id = ${org.id} and consumed_at is not null and coalesce(drained_at, ended_at) >= ${from}::date`)).rows as any[];
  same("chemicals, actual cost", use.rows.reduce((s: number, x: any) => s + Number(x.cells[use.columns.findIndex((c: any) => c.key === "cost")] ?? 0), 0), cost);
  console.log(`${org.name}, ${from} to ${today}: ${n} figures compared, ${bad} different. ${screen.loads} batches, ${screen.overall.reruns} re-dyes, ${use.records} ingredient lines, ${late.jobs.length} dated jobs.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
