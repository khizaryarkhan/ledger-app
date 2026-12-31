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
  // The second four agents, against plain SQL or the screen's own total.
  const q = async (text: any) => (await db.execute(text)).rows[0] as any, period = sql`between ${from}::date and ${today}::date`;
  const { marginReport } = await import("../lib/dyeing/margin-server"), { onTimeReport } = await import("../lib/dyeing/on-time-server"), { listOrders } = await import("../lib/dyeing/orders-server"), { scheduleBoard } = await import("../lib/dyeing/schedule-server"), { deliverableFor } = await import("../lib/dyeing/delivery-server");
  const jc = await report("job_cost", [], ["total", "dye_cost", "batches"]), jq = await q(sql`select count(*)::int n, sum(coalesce(ingredient_cost,0)+coalesce(service_cost,0))::float8 t, sum(ingredient_cost)::float8 d from process_batches where org_id = ${org.id} and status='Done' and actual_out_qty is not null and ended_at::date ${period}`);
  same("cost, batches", cell(jc, null, "batches"), jq.n); same("cost, total", cell(jc, null, "total") ?? 0, jq.t ?? 0); same("cost, dyes", cell(jc, null, "dye_cost") ?? 0, jq.d ?? 0);
  const mr = await marginReport(org.id, from, today), mg = await report("margin", [], ["revenue", "cost", "margin", "margin_pct"]);
  if (mr.rows.length) { for (const [k, v] of [["revenue", mr.total.revenue], ["cost", mr.total.cost], ["margin", mr.total.margin], ["margin_pct", mr.total.marginPct]] as const) same(`margin, ${k}`, cell(mg, null, k), v); }
  const dl = await report("deliveries", [], ["deliveries", "kg"]), dq = await q(sql`select count(distinct d.id)::int n, coalesce(sum(l.qty_out),0)::float8 kg from customer_deliveries d join customer_delivery_lines l on l.delivery_id = d.id where d.org_id = ${org.id} and d.status='Posted' and d.delivery_date ${period}`);
  same("deliveries", dl.rows.reduce((s: number, x: any) => s + Number(x.cells[dl.columns.findIndex((c: any) => c.key === "deliveries")] ?? 0), 0), dq.n); if (dl.rows.length === 1 && !dl.columns.some((c: any) => c.key === "uom")) same("delivered", cell(dl, null, "kg") ?? 0, dq.kg);
  const ot = await onTimeReport(org.id, today, null, null), or = await report("on_time", [], ["judged", "on_time", "on_time_pct", "lots"]);
  same("on time, judged", cell(or, null, "judged"), ot.overall.judged); same("on time, lots", cell(or, null, "lots"), ot.lots.length); if (ot.overall.pct != null) same("on time %", Math.round(cell(or, null, "on_time_pct") * 10) / 10, ot.overall.pct);
  const os = (await listOrders(org.id)).filter(o => o.status !== "Cancelled"), ord = await report("orders", [], ["ordered", "received", "to_come", "delivered"]), oq = await q(sql`select coalesce(sum(l.kg),0)::float8 kg from dye_order_lines l join dye_orders o on o.id = l.order_id where o.org_id = ${org.id} and o.status <> 'Cancelled'`);
  same("orders, ordered", cell(ord, null, "ordered") ?? 0, oq.kg); same("orders, received", cell(ord, null, "received") ?? 0, os.reduce((s, o) => s + o.total.received, 0)); same("orders, still to come", cell(ord, null, "to_come") ?? 0, os.reduce((s, o) => s + o.toCome, 0));
  const owners = (await db.execute(sql`select distinct owner_party_id id from process_batches where org_id = ${org.id} and owner_party_id is not null and status = 'Done'`)).rows as any[], here = (await Promise.all(owners.map(o => deliverableFor(org.id, o.id)))).flat(), rd2 = await readFacts("ready", input);
  same("ready to deliver", rd2.facts.reduce((s, f) => s + (f.n.ready ?? 0), 0), here.reduce((s, r) => s + r.available, 0)); same("held back", rd2.facts.reduce((s, f) => s + (f.n.held ?? 0), 0), here.reduce((s, r) => s + (r.blocked ? r.remaining : 0), 0));
  const pl = await readFacts("plan", input), pq = await q(sql`select count(*)::int n, coalesce(sum(planned_qty),0)::float8 kg from process_batches b join work_centres w on w.id = b.work_centre_id where b.org_id = ${org.id} and b.status in ('Planned','Running')`);
  same("the plan, batches", pl.facts.length, pq.n); same("the plan, kg", pl.facts.reduce((s, f) => s + (f.n.kg ?? 0), 0), pq.kg);
  const ahead = new Date(Date.parse(today) + 6 * 864e5).toISOString().slice(0, 10), cap = await readFacts("capacity", { ...input, from: today, to: ahead }), sb = await scheduleBoard(org.id, today, 7, 0);
  same("machine load, booked", cap.facts.reduce((s, f) => s + (f.n.booked ?? 0), 0), sb.machines.flatMap(m => m.cells).reduce((s, c) => s + c.bookedHours, 0)); same("machine load, days over", cap.facts.reduce((s, f) => s + (f.n.over ?? 0), 0), sb.machines.flatMap(m => m.cells).filter(c => c.over).length);
  const lq = await q(sql`select (select count(*)::int from dye_samples where org_id=${org.id} and status='Open') samples, (select count(*)::int from formulas where org_id=${org.id}) formulas, (select count(*)::int from colour_approvals where org_id=${org.id}) approvals, (select count(*)::int from lab_dips where org_id=${org.id} and decision in ('Approved','Adjust','Rejected') and decided_on ${period}) dips, (select count(*)::int from formula_lines l join formulas f on f.id=l.formula_id where f.org_id=${org.id} and f.status<>'Retired') lines`);
  for (const [d, v] of [["samples", lq.samples], ["formulas", lq.formulas], ["approvals", lq.approvals], ["lab_dips", lq.dips], ["recipes", lq.lines]] as const) same(d, (await readFacts(d, input)).facts.length, v);
  console.log(`${org.name}, ${from} to ${today}: ${n} figures compared, ${bad} different. ${screen.loads} batches, ${screen.overall.reruns} re-dyes, ${use.records} ingredient lines, ${late.jobs.length} dated jobs.`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
