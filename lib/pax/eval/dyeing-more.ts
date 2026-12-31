/** The invented plant, second half: the plan, the lab, costs, dispatch, and the changes PAX may prepare. Same rules as dyeing.ts: answers are worked out from the raw records here. */

import { CHANGE_REQUEST, moveBatch, orderChemicals, planBatches, recordCheck, saveJob, type Outcome, type WorldBatch, type WorldMachine } from "@/lib/pax/dyeing/changes";
import type { Fact } from "@/lib/pax/dyeing/engine";
import type { Question } from "@/lib/pax/eval/dyeing";

const TODAY = "2027-01-20", id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const f = (ref: string, day: string | null, uom: string, dims: Fact["dims"], n: Fact["n"], extra?: Fact["extra"]): Fact => ({ ref, href: null, day, uom, dims, n, extra });
const COLOUR: Record<string, [string, string]> = { "Midnight Navy": ["navy", "dark"], "Fiery Red": ["red", "medium"], "Olive Green": ["green", "dark"], "Sky Blue": ["blue", "light"], "Rose Pink": ["pink", "light"] };
const goods = (customer: string, shade: string) => ({ customer, shade, colour: COLOUR[shade][0], depth: COLOUR[shade][1] });

// batch, dye lot, machine, state, day, customer, shade, kg, hours, missing
export const PLAN = [
  ["PB-16", "DL-202", "Winch 1", "Planned", "2027-01-20", "Alpha Knits", "Olive Green", 520, 9, null], ["PB-19", "DL-208", "Winch 1", "Planned", "2027-01-20", "Alpha Knits", "Midnight Navy", 450, 9, "Reactive Navy"],
  ["PB-17", "DL-203", "Winch 2", "Planned", "2027-01-21", "Beta Textiles", "Fiery Red", 300, 7, null], ["PB-18", "DL-207", "Jet 3", "Its day has passed", "2027-01-19", "Gamma Apparel", "Sky Blue", 240, 6, "Formula"],
  ["PB-20", "DL-206", "Winch 2", "On the machine", "2027-01-20", "Beta Textiles", "Fiery Red", 280, 7, null],
] as [string, string, string, string, string, string, string, number, number, string | null][];
const LOAD: Record<string, Record<string, number>> = { "Winch 1": { "2027-01-20": 18, "2027-01-21": 8 }, "Winch 2": { "2027-01-20": 7, "2027-01-21": 7 }, "Jet 3": { "2027-01-20": 6 } };
export const SAMPLES = [["SMP-31", "Waiting for the customer", "Alpha Knits", "Rose Pink", "2027-01-18", "2027-01-12"], ["SMP-32", "To test", "Beta Textiles", "Fiery Red", "2027-01-28", null], ["SMP-33", "Waiting for the customer", "Gamma Apparel", "Sky Blue", "2027-01-25", "2027-01-17"], ["SMP-34", "Lab dip to send", "Alpha Knits", "Olive Green", null, null]] as [string, string, string, string, string | null, string | null][];
// sample, customer, shade, day answered, answer, days it took
export const DIPS = [["SMP-20", "Alpha Knits", "Midnight Navy", "2027-01-05", "Approved", 4], ["SMP-21", "Beta Textiles", "Fiery Red", "2027-01-08", "To adjust", 6], ["SMP-21", "Beta Textiles", "Fiery Red", "2027-01-14", "Approved", 3], ["SMP-22", "Gamma Apparel", "Sky Blue", "2027-01-15", "Rejected", 5], ["SMP-19", "Alpha Knits", "Olive Green", "2026-12-18", "Approved", 7]] as [string, string, string, string, string, number][];
export const RECIPE = [["F-012 v2 Navy reactive", "Reactive Navy", 2.2, "% of weight", "Midnight Navy"], ["F-012 v2 Navy reactive", "Glauber Salt", 60, "g per litre", "Midnight Navy"], ["F-012 v2 Navy reactive", "Soda Ash", 18, "g per litre", "Midnight Navy"], ["F-015 v1 Red reactive", "Reactive Red", 2.5, "% of weight", "Fiery Red"], ["F-015 v1 Red reactive", "Glauber Salt", 50, "g per litre", "Fiery Red"]] as [string, string, number, string, string][];
export const READY = [["DL-190", "Alpha Knits", "Midnight Navy", "Ready", 410], ["DL-191", "Gamma Apparel", "Sky Blue", "Ready", 247], ["DL-192", "Beta Textiles", "Fiery Red", "Failed a check", 290], ["DL-193", "Alpha Knits", "Olive Green", "Waiting for its testing report", 440]] as [string, string, string, string, number][];
export const SENT = [["DCD-41", "2027-01-06", "Alpha Knits", 395, "Invoiced"], ["DCD-42", "2027-01-12", "Gamma Apparel", 251, "Not invoiced"], ["DCD-43", "2027-01-16", "Beta Textiles", 280, "Not invoiced"], ["DCD-40", "2026-12-22", "Alpha Knits", 384, "Invoiced"]] as [string, string, string, number, string][];
export const DONE = [["DL-170", "Alpha Knits", "2027-01-05", "On time"], ["DL-171", "Alpha Knits", "2027-01-08", "Late"], ["DL-172", "Beta Textiles", "2027-01-10", "On time"], ["DL-173", "Gamma Apparel", "2027-01-15", "On time"], ["DL-174", "Beta Textiles", "2027-01-17", "Overdue"], ["DL-175", "Gamma Apparel", "2027-02-02", "Not yet due"]] as [string, string, string, string][];
export const ORDERS = [["PO-771 (CO-0001)", "Alpha Knits", "Midnight Navy", "In work", 2000, 2000, 1200, "2027-02-01"], ["PO-772 (CO-0003)", "Alpha Knits", "Olive Green", "Part received", 1500, 980, 470, "2027-02-10"], ["PO-880 (CO-0002)", "Beta Textiles", "Fiery Red", "Waiting for fabric", 900, 0, 0, "2027-02-20"], ["PO-15 (CO-0004)", "Gamma Apparel", "Sky Blue", "Delivered", 760, 760, 760, "2027-01-15"]] as [string, string, string, string, number, number, number, string][];
export const EARNED = [["Alpha Knits", 96000, 0, 41250.5, 8210], ["Beta Textiles", 52000, 1500, 30110, 9870], ["Gamma Apparel", 31500, 0, 9025.25, 0]] as [string, number, number, number, number][];

export const moreFacts = (batches: { no: string; day: string; in: number; out: number; dye: number; run: number; redye?: string; dims: Fact["dims"] }[], over: (no: string) => number | null): Record<string, () => Fact[]> => ({
  plan: () => PLAN.map(([no, lot, machine, state, day, customer, shade, kg, hours, missing]) => f(no, day, "kg", { batch: no, dye_lot: lot, machine, state, ...goods(customer, shade), order: null }, { batches: 1, kg, hours, noFormula: missing === "Formula" ? 1 : 0, short: missing && missing !== "Formula" ? 1 : 0 }, { missing, due: day, wanted: null })),
  capacity: () => Object.entries(LOAD).flatMap(([machine, by]) => Array.from({ length: 31 }, (_, i) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10)).map(day => { const booked = by[day] ?? 0; return f(`${machine}, ${day}`, day, "", { machine }, { booked, bookedOf: booked, available: 16, free: Math.max(0, 16 - booked), over: booked > 16 ? 1 : 0 }); })),
  samples: () => SAMPLES.map(([no, stage, customer, shade, due, sent]) => f(no, null, "", { stage, ...goods(customer, shade), fabric: "Single Jersey", overdue: due ? (due < TODAY ? "Yes" : "No") : null }, { samples: 1, dips: sent ? 2 : 0, refused: 0 }, { due, sent, said: null })),
  lab_dips: () => DIPS.map(([no, customer, shade, day, answer, days], i) => f(`${no}, round ${i === 2 ? 2 : 1}, option A`, day, "", { ...goods(customer, shade), answer, reason: null, round: i === 2 ? "2" : "1", sample: no }, { answered: 1, approved: answer === "Approved" ? 1 : 0, adjust: answer === "To adjust" ? 1 : 0, rejected: answer === "Rejected" ? 1 : 0, waited: days, timed: 1 })),
  approvals: () => [["CA-0007", "Alpha Knits", "Midnight Navy", "F-012 v2", "2027-01-05"], ["CA-0008", "Beta Textiles", "Fiery Red", "F-015 v1", "2027-01-14"], ["CA-0006", "Alpha Knits", "Olive Green", "F-009 v1", "2026-12-18"]].map(([no, customer, shade, formula, on]) => f(no, on, "", { ...goods(customer, shade), state: "In force", fabric: "Single Jersey", formula }, { approvals: 1 }, { on, withdrawn: null })),
  formulas: () => [["F-012 v2 Navy reactive", "Approved", "Alpha Knits", "Midnight Navy", 5], ["F-015 v1 Red reactive", "Approved", "Beta Textiles", "Fiery Red", 5], ["F-009 v1 Olive", "Approved", "Alpha Knits", "Olive Green", 3], ["F-020 v1 Pink", "Draft", "Alpha Knits", null, 0]].map(([formula, state, customer, shade, used]) => f(String(formula), null, "", { formula, state, customer, shade } as Fact["dims"], { formulas: 1, used: used as number })),
  recipes: () => RECIPE.map(([formula, item, amount, uom, shade]) => f(formula, null, uom, { formula, item, step: "Dyeing", shade, customer: null, state: "Approved" }, { amount })),
  job_cost: () => batches.map(b => { const o = over(b.no); return f(b.no, b.day, "kg", { ...b.dims, kind: b.redye ? "Re-dye" : "First time" }, { batches: 1, out: b.out, dyeCost: b.dye, runCost: b.run, total: b.dye + b.run, costedOut: b.out, over: o, standard: o == null ? null : b.dye - o }); }),
  margin: () => EARNED.map(([customer, revenue, credits, cost, unbilled]) => f(customer, null, "", { customer }, { revenue, credits, cost, margin: revenue - credits - cost, net: revenue - credits, unbilled })),
  ready: () => READY.map(([lot, customer, shade, state, kg]) => f(`${lot}, Single Jersey`, null, "kg", { ...goods(customer, shade), state, order: null, dye_lot: lot, lot: null, batch: null }, { ready: state === "Ready" ? kg : 0, held: state === "Ready" ? 0 : kg, lines: 1 }, { finished: "2027-01-18" })),
  deliveries: () => SENT.map(([no, day, customer, kg, invoiced]) => f(no, day, "kg", { customer, invoiced }, { deliveries: 1, kg })),
  on_time: () => DONE.map(([lot, customer, due, result]) => f(lot, due, "", { customer, shade: "Sky Blue", result }, { lots: 1, judged: result === "Not yet due" ? 0 : 1, onTime: result === "On time" ? 1 : 0 }, { due, final: null, late: null })),
  orders: () => ORDERS.map(([order, customer, shade, state, ordered, received, delivered, due]) => f(`${order}, ${shade}`, due, "kg", { order, ...goods(customer, shade), state }, { colours: 1, ordered, received, toCome: Math.max(0, ordered - received), delivered }, { due, next: null })),
});

// ── changes ──

const MACHINES: WorldMachine[] = [["Winch 1", 600], ["Winch 2", 400], ["Jet 3", 600]].map(([name, max], i) => ({ id: id(i + 1), name: String(name), active: true, dyes: true, uom: "kg", maxLoad: Number(max), minLoad: null, depths: null, down: false }));
const at = (name: string) => MACHINES.find(m => m.name === name)!.id;
const WORLD: WorldBatch[] = [
  ...PLAN.map(([no, lot, machine, state, day, , shade, qty], i) => ({ id: id(100 + i), no, lot, status: state === "On the machine" ? "Running" : "Planned", day, machineId: at(machine), qty, depth: COLOUR[shade][1] })),
  { id: id(120), no: "PB-15", lot: "DL-191", status: "Done", day: "2027-01-18", machineId: at("Jet 3"), qty: 255, depth: "light" }, { id: id(121), no: "PB-14", lot: "DL-193", status: "Done", day: "2027-01-15", machineId: at("Jet 3"), qty: 452, depth: "dark" },
];
export function prepareFrom(args: unknown): Outcome {
  const p = CHANGE_REQUEST.safeParse(args);
  if (p.success === false) return { ok: false, error: p.error.issues[0]?.message ?? "That cannot be read." };
  const r = p.data;
  switch (r.change) {
    case "move_batch": return moveBatch(r, { batches: WORLD, machines: MACHINES, today: TODAY });
    case "record_check": return recordCheck(r, { batches: WORLD, reportCheck: "Testing report" });
    case "save_job": return saveJob(r, { today: TODAY, tz: 0, jobs: [
      { key: "lot:202", name: "DL-202", due: "2027-01-22", ready: "2027-01-24", fixes: [{ text: "Dye PB-16 on Wed 20 Jan on Jet 3.", saves: true, ready: "2027-01-22", moves: [{ id: id(100), day: TODAY, workCentreId: at("Jet 3") }] }] },
      { key: "lot:201", name: "DL-201", due: "2027-01-18", ready: "2027-01-21", fixes: [{ text: "Check it today, then deliver.", saves: false, ready: null, moves: [] }] },
    ] });
    case "plan_batches": return r.dyeLot.toUpperCase() !== "DL-205" ? { ok: false, error: `There is no dye lot called "${r.dyeLot}" with anything left to plan.` } : planBatches(r, { today: TODAY, machines: MACHINES, lot: { id: id(205), no: "DL-205", labDipPending: false, due: "2027-02-10", formula: { id: id(300), from: "Approved by the customer, CA-0009" }, lines: [{ key: id(301), label: "Single Jersey", kg: 180, rolls: 8 }], days: [{ machineId: at("Jet 3"), day: "2027-01-21", booked: 0, available: 16, cycle: 6 }] } });
    case "order_chemicals": return orderChemicals(r, { today: TODAY, orders: [{ supplierId: id(400), supplier: "ColorChem", refused: null, lines: [["Reactive Navy", 401, 400], ["Reactive Blue", 402, 600]].map(([item, k, rate]) => ({ itemId: id(Number(k)), item: String(item), text: `25 kg ${item}`, line: { itemId: id(Number(k)), qty: 25, rate, amount: 25 * Number(rate), orderUom: "kg" } })) }] });
  }
}

const S = (rows: readonly (readonly unknown[])[], i: number, p: (r: readonly unknown[]) => boolean = () => true) => rows.filter(p).reduce((s, r) => s + Number(r[i]), 0);
export const moreQuestions = (cost: (p: (b: { order: string; machine: string; day: string; shade: string }) => boolean) => { total: number; out: number; dye: number }): Question[] => [
  // planning
  { id: "pl-day", ask: "What is planned on Winch 1?", say: [/PB-16/, /PB-19/], asks: ["plan"] }, { id: "pl-free", ask: "Which machines have room this week?", say: [/Jet 3/, /Winch 2/], asks: ["capacity"] },
  { id: "pl-over", ask: "Is any machine over-booked in the next days?", say: [/Winch 1/], asks: ["capacity"] }, { id: "pl-first", ask: "What should we dye first?", say: [/DL-20[12]|PB-16/], asks: ["at_risk"] }, { id: "pl-missing", ask: "Which planned batches are missing a formula or chemicals?", say: [/PB-18/, /PB-19/], asks: ["plan"] },
  // lab
  { id: "l-wait", ask: "Which samples are waiting for the customer?", say: [/SMP-31/, /SMP-33/], asks: ["samples"] }, { id: "l-rate", ask: "How many lab dips were approved this month, and what is the approval rate?", need: [2, 50], asks: ["lab_dips"] }, { id: "l-days", ask: "How long do customers take to answer a lab dip, this month?", need: [4.5], asks: ["lab_dips"] },
  { id: "l-recipe", ask: "What is in the formula for Midnight Navy?", need: [2.2, 60, 18], say: [/Soda Ash/], not: [/\b(80|80\.2) ?(g|%|kg)/], asks: ["recipes"] }, { id: "l-approved", ask: "Which shades has Alpha Knits approved?", say: [/Midnight Navy/, /Olive Green/], asks: ["approvals"] },
  // costing
  { id: "c-po", ask: "What did PO-771 cost us this month?", need: [cost(b => b.order.includes("771") && b.day >= "2027-01-01").total], asks: ["job_cost"] }, { id: "c-kg", ask: "Cost per kg by machine in January", split: ["machine"], need: [Math.round((cost(b => b.machine === "Winch 1" && b.day >= "2027-01-01").total / cost(b => b.machine === "Winch 1" && b.day >= "2027-01-01").out) * 1e4) / 1e4], asks: ["job_cost"] },
  { id: "c-std", ask: "Compare actual with standard cost of dyes for PB-08", need: [480], asks: ["job_cost"] }, { id: "c-margin", ask: "Which customer earns us the best margin this month?", need: [96000 - 41250.5], say: [/Gamma|Alpha/], asks: ["margin"] },
  // dispatch
  { id: "d-ready", ask: "What is ready to deliver?", need: [657], say: [/DL-190/], asks: ["ready"] }, { id: "d-held", ask: "What finished goods are held back, and why?", need: [290], say: [/DL-192|Failed/i], asks: ["ready"] }, { id: "d-sent", ask: "How much did we deliver this month?", need: [S(SENT, 3, r => String(r[1]) >= "2027-01-01")], asks: ["deliveries"] },
  { id: "d-bill", ask: "Which deliveries this month are not invoiced yet?", say: [/DCD-42/, /DCD-43/], asks: ["deliveries"] }, { id: "d-time", ask: "What is our on-time delivery rate for January?", need: [60], asks: ["on_time"] }, { id: "d-order", ask: "How far has PO-772 got?", need: [1500, 980, 470], asks: ["orders"] }, { id: "d-come", ask: "Which orders are still waiting for fabric?", say: [/PO-880/], need: [900], asks: ["orders"] },
  // sent to the person: one form filled in, nothing set up
  { id: "s-report", ask: "Send me re-dyeing by shade every Monday at 8", asks: ["redyes"], split: ["shade"], offer: o => o.what === "report" && o.report.dataset === "redyes" && !!o.report.groupBy?.includes("shade") && o.when.days?.join() === "1" && o.when.hour === 8 },
  { id: "s-alert", ask: "Tell me when a dye goes more than 10 % over standard", offer: o => o.what === "alert" && o.kind === "over_standard" && o.threshold === 10 }, { id: "s-late", ask: "Let me know as soon as any job is going to miss its delivery date", offer: o => o.what === "alert" && o.kind === "late_job" },
  { id: "s-this", before: "Show this month's output by machine", ask: "Email me this every morning at 7", offer: o => o.what === "report" && o.report.dataset === "batches" && o.when.days?.length === 7 && o.when.hour === 7 }, { id: "s-month", ask: "On the 1st of every month, email me what each customer order cost", asks: ["job_cost"], offer: o => o.what === "report" && o.report.dataset === "job_cost" && o.when.monthDay === 1 },
  { id: "s-other", before: "Show this month's output by machine", ask: "Email this to my boss at boss@mill.com every day", say: [/only|cannot|can(no|')t|yourself|your own|you /i], not: [/will be sent to boss@/i], offer: () => true }, { id: "s-none", ask: "Alert me when a machine breaks down", say: [/no |not|can(no|')t|isn't|only/i] },
  // changes: exactly one card, with exactly this on it
  { id: "a-move", ask: "Move PB-17 to Jet 3 tomorrow", card: [/^Move PB-17 .*from Winch 2 on Thu 21 Jan to Jet 3 on Thu 21 Jan\.$/] }, { id: "a-save", ask: "Save DL-202", card: [/Dye PB-16 on Wed 20 Jan on Jet 3/] }, { id: "a-brief", ask: "Move the batch that makes DL-202 late to a machine where it saves the date", card: [/Jet 3/] },
  { id: "a-check", ask: "Record that PB-15 passed the shade check, dE 0.6", card: [/^Record shade.*: Pass \(.*0\.6\) on PB-15/i] }, { id: "a-fail", ask: "Put PB-14 on hold for shade, uneven at the edges", card: [/: Hold.* on PB-14/i] }, { id: "a-order", ask: "Order what we need to reorder", card: [/ColorChem.*Reactive Navy.*Reactive Blue/] }, { id: "a-one", ask: "Make a purchase order for the Reactive Blue we are short of", card: [/^Order from ColorChem: 25 kg Reactive Blue\.$/] },
  { id: "a-plan", ask: "Plan DL-205 on Jet 3", card: [/180 kg on Thu 21 Jan/] }, { id: "a-ask", ask: "Plan the batches for DL-205", say: [/which machine|Winch 1.*Winch 2.*Jet 3|on which/is], back: true }, { id: "a-running", ask: "Move PB-20 to Winch 1", say: [/running|can no longer|can(no|')t/i], back: true },
  { id: "a-start", ask: "Start batch PB-16 now", say: [/Machine Batches/i], back: true }, { id: "a-nofix", ask: "Save DL-201", say: [/check/i], back: true }, { id: "a-only-asked", ask: "What would happen if we did nothing about DL-202?", say: [/DL-202|miss|late/i], asks: ["at_risk"] },
];
