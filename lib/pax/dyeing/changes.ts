/**
 * Changes to dye house work that PAX may PREPARE (pure). A model only names things; which batch, machine, lot or supplier that is, and the
 * exact request, are worked out here from the records. Nothing runs until the person presses Apply, and then through the same route as the
 * button on the screen, as that person. Whatever is not on this list cannot be prepared: adding one is a decision, made route by route.
 */

import { z } from "zod";
import { suggestBatches, type PlanLine } from "@/lib/dyeing/dye-lot";
import type { Duty } from "@/lib/dyeing/job-duties";
import { runsDepth } from "@/lib/dyeing/preflight";
import { sayDay } from "@/lib/dyeing/morning";
import type { PlainRequest } from "@/lib/pax/plain-request";

export const CHANGE_KINDS = ["move_batch", "save_job", "plan_batches", "record_check", "order_chemicals"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
/** The route each one ends in, and the duty that route needs. */
export const CHANGES: Record<ChangeKind, { route: RegExp; duty: Duty; what: string; admin?: boolean }> = {
  move_batch: { route: /^\/api\/production\/schedule$/, duty: "plan", what: "move a planned batch" },
  save_job: { route: /^\/api\/production\/late$/, duty: "plan", what: "make the change that saves a job's date" },
  plan_batches: { route: /^\/api\/customer-stock\/dye-lots\/[0-9a-f-]{36}\/batches$/, duty: "plan", what: "plan the batches of a dye lot" },
  record_check: { route: /^\/api\/production\/batches\/[0-9a-f-]{36}\/checks$/, duty: "check", what: "record a check" },
  order_chemicals: { route: /^\/api\/trade-documents\/purchase-orders$/, duty: "buy", what: "order what Reorder suggests", admin: true },
};
/** Whether a prepared request goes to a route on the list. */
export const isPreparedRoute = (method: string, path: string) => method === "POST" && Object.values(CHANGES).some(c => c.route.test(path));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => { const t = new Date(`${s}T00:00:00Z`); return !Number.isNaN(+t) && t.toISOString().slice(0, 10) === s; }, "That is not a real day."), name = z.string().trim().min(1).max(120);
export const CHANGE_REQUEST = z.discriminatedUnion("change", [
  z.object({ change: z.literal("move_batch"), batch: name, day: day.optional(), machine: name.optional() }).strict(),
  z.object({ change: z.literal("save_job"), job: name }).strict(),
  z.object({ change: z.literal("plan_batches"), dyeLot: name, machine: name.optional(), day: day.optional() }).strict(),
  z.object({ change: z.literal("record_check"), batch: name, check: z.string().trim().min(1).max(64), result: z.enum(["Pass", "Fail", "Hold"]), value: z.string().trim().max(64).optional(), note: z.string().trim().max(255).optional() }).strict(),
  z.object({ change: z.literal("order_chemicals"), supplier: name.optional(), items: z.array(name).max(30).optional() }).strict(),
]);
export type ChangeRequest = z.infer<typeof CHANGE_REQUEST>;
type Of<K extends ChangeKind> = Extract<ChangeRequest, { change?: K }>;

// ── what the records say ──

export type WorldBatch = { id: string; no: string; lot: string | null; status: string; day: string | null; machineId: string; qty: number; depth: string | null };
export type WorldMachine = { id: string; name: string; active: boolean; dyes: boolean; uom: string | null; maxLoad: number | null; minLoad: number | null; depths: string[] | null; down: boolean };
export type WorldJob = { key: string; name: string; due: string; ready: string | null; fixes: { text: string; saves: boolean; ready: string | null; moves: { id: string; day: string; workCentreId: string }[] }[] };
export type WorldLot = { id: string; no: string; labDipPending: boolean; lines: PlanLine[]; formula: { id: string; from: string } | null; due: string | null; days: { machineId: string; day: string; booked: number; available: number | null; cycle: number }[] };
export type WorldOrder = { supplierId: string | null; supplier: string; /** Why it cannot be ordered from here, in words. */ refused: string | null; lines: { itemId: string; item: string; line: Record<string, unknown> | null; text: string }[] };

export type Prepared = { method: "POST"; path: string; body: Record<string, unknown>; summary: string; /** Things worth knowing before pressing Apply. */ notes: string[] };
export type Outcome = { ok: true; changes: Prepared[]; left: string[] } | { ok: false; error: string };
const REORDER_MEMO = "From Reorder";
const no = (error: string): Outcome => ({ ok: false, error });
/** What a card may say at most (MAX_SUMMARY_CHARS in policy.ts): a longer one is cut, never refused. */
const short = (t: string) => (t.length > 300 ? `${t.slice(0, 297)}...` : t);
const one = (c: Prepared): Outcome => ({ ok: true, changes: [{ ...c, summary: short(c.summary) }], left: [] });
const kg = (n: number) => `${Math.round(n * 100) / 100} kg`;

/** The one record a name means: the whole name first, then part of it. Two that fit are a question, never a guess. */
export function pick<T>(list: readonly T[], wanted: string, nameOf: (x: T) => string, noun: string): { ok: true; row: T } | { ok: false; error: string } {
  const w = wanted.trim().toLowerCase().replace(/\s+/g, " "), norm = (x: T) => nameOf(x).toLowerCase().replace(/\s+/g, " ").trim();
  for (const fits of [list.filter(x => norm(x) === w), list.filter(x => norm(x).includes(w))]) {
    if (fits.length === 1) return { ok: true, row: fits[0] };
    if (fits.length > 1) return { ok: false, error: `"${wanted}" fits ${fits.length} ${noun}: ${fits.slice(0, 6).map(nameOf).join(", ")}${fits.length > 6 ? " and more" : ""}. Which one?` };
  }
  return { ok: false, error: `There is no ${noun.replace(/(ch|s)es$/, "$1").replace(/s$/, "")} called "${wanted}".${list.length && list.length <= 12 ? ` There is: ${list.map(nameOf).join(", ")}.` : ""}` };
}
/** A batch by its own number, or by its dye lot when that lot has only one that fits. */
function batchOf(list: readonly WorldBatch[], wanted: string) {
  const byNo = pick(list, wanted, b => b.no, "batches");
  if (byNo.ok) return byNo;
  const inLot = list.filter(b => b.lot?.toLowerCase() === wanted.trim().toLowerCase());
  if (inLot.length === 1) return { ok: true as const, row: inLot[0] };
  return inLot.length ? { ok: false as const, error: `Dye lot ${wanted} has ${inLot.length} batches: ${inLot.map(b => b.no).join(", ")}. Which one?` } : byNo;
}

export function moveBatch(r: Of<"move_batch">, w: { batches: WorldBatch[]; machines: WorldMachine[]; today: string }): Outcome {
  if (!r.day && !r.machine) return no("Say which day or which machine it should go to.");
  const got = batchOf(w.batches, r.batch);
  if (got.ok === false) return no(got.error);
  const b = got.row, from = w.machines.find(m => m.id === b.machineId);
  if (b.status !== "Planned") return no(`${b.no} is ${b.status.toLowerCase()} and can no longer be moved.`);
  let to = from;
  if (r.machine) { const m = pick(w.machines.filter(x => x.active), r.machine, x => x.name, "machines"); if (m.ok === false) return no(m.error); to = m.row; }
  if (!to) return no(`${b.no} is on a machine that is no longer there. Name the machine it should go to.`);
  const when = r.day ?? b.day;
  if (r.day && r.day < w.today) return no("That day has passed. Choose today or a later day.");
  if (when === b.day && to.id === b.machineId) return no(`${b.no} is already planned there${when ? ` for ${sayDay(when)}` : ""}.`);
  if (to.id !== b.machineId) {
    if (to.uom && from?.uom && to.uom.toLowerCase() !== from.uom.toLowerCase()) return no(`${to.name} is measured in ${to.uom}, not ${from.uom}.`);
    if (to.maxLoad != null && b.qty > to.maxLoad + 1e-6) return no(`${b.no} is ${kg(b.qty)}, more than ${to.name} takes (${kg(to.maxLoad)}).`);
  }
  const notes = [
    ...(to.down ? [`${to.name} is stopped now, and nobody has said until when.`] : []), ...(to.minLoad != null && b.qty < to.minLoad - 1e-6 ? [`${b.no} is smaller than ${to.name} likes (${kg(to.minLoad)}).`] : []),
    ...(!runsDepth(to.depths, b.depth) ? [`${to.name} is kept for ${to.depths!.join(" and ")} colours, and this one is ${b.depth}.`] : []),
  ];
  return one({
    method: "POST", path: "/api/production/schedule", body: { moves: [{ id: b.id, day: when, workCentreId: to.id, was: { day: b.day, workCentreId: b.machineId } }] }, notes,
    summary: `Move ${b.no}${b.lot ? ` (dye lot ${b.lot})` : ""}, ${kg(b.qty)}, from ${from?.name ?? "its machine"}${b.day ? ` on ${sayDay(b.day)}` : " with no day"} to ${to.name}${when ? ` on ${sayDay(when)}` : " with no day"}.`,
  });
}

export function saveJob(r: Of<"save_job">, w: { jobs: WorldJob[]; today: string; tz: number }): Outcome {
  const got = pick(w.jobs, r.job, j => j.name, "jobs with a date");
  if (got.ok === false) return no(got.error);
  const j = got.row, fix = j.fixes.find(f => f.moves.length && f.saves) ?? j.fixes.find(f => f.moves.length);
  if (!fix) return no(`No move on the plan helps ${j.name}.${j.fixes[0] ? ` What helps: ${j.fixes[0].text}` : ""}`);
  return one({
    method: "POST", path: "/api/production/late", body: { key: j.key, moves: fix.moves.map(({ id, day: d, workCentreId }) => ({ id, day: d, workCentreId })), today: w.today, tz: w.tz }, notes: fix.saves ? [] : [`It helps, but ${j.name} would still miss its date.`],
    summary: `${fix.text} ${j.name} is due ${sayDay(j.due)}${j.ready ? `, would be ready ${sayDay(j.ready)} as planned now` : ""}${fix.ready ? `, and ${sayDay(fix.ready)} with this change` : ""}.`,
  });
}

export function planBatches(r: Of<"plan_batches">, w: { lot: WorldLot; machines: WorldMachine[]; today: string }): Outcome {
  const { lot } = w, open = lot.lines.filter(l => l.kg >= 0.01), total = open.reduce((s, l) => s + l.kg, 0), able = w.machines.filter(m => m.active && m.dyes);
  if (!open.length) return no(`Everything in dye lot ${lot.no} is in a batch already.`);
  if (!r.machine) return no(`${kg(total)} of dye lot ${lot.no} has no machine yet. Which machine? There is: ${able.map(m => `${m.name}${m.maxLoad != null ? ` (up to ${kg(m.maxLoad)})` : ""}`).join(", ")}.`);
  const got = pick(able, r.machine, m => m.name, "dyeing machines");
  if (got.ok === false) return no(got.error);
  if (r.day && r.day < w.today) return no("That day has passed. Choose today or a later day.");
  const m = got.row, plan = suggestBatches(open, { max: m.maxLoad, min: m.minLoad });
  if (plan.warnings.length) return no(`${plan.warnings[0]} Plan it on the dye lot's own page, where the rolls can be shared out.`);
  // Each takes the first day with room for it, as the drawer on the dye lot does.
  const mine = lot.days.filter(d => d.machineId === m.id), taken = new Map<string, number>();
  const days = plan.batches.map(() => {
    const d = r.day ?? mine.find(x => x.available != null && x.cycle > 0 && x.booked + x.cycle * ((taken.get(x.day) ?? 0) + 1) <= x.available + 1e-9)?.day ?? null;
    if (d) taken.set(d, (taken.get(d) ?? 0) + 1);
    return d;
  });
  const full = [...taken].filter(([d, n]) => { const x = mine.find(c => c.day === d); return x?.available != null && x.cycle > 0 && x.booked + x.cycle * n > x.available + 1e-9; }).map(([d]) => d);
  const size = plan.batches.map(b => b.shares.reduce((s, x) => s + x.kg, 0)), small = m.minLoad != null && size.some(q => q < m.minLoad! - 1e-6), late = lot.due ? days.filter(d => d && d > lot.due!) : [];
  return one({
    method: "POST", path: `/api/customer-stock/dye-lots/${lot.id}/batches`,
    body: { batches: plan.batches.map((b, i) => ({ workCentreId: m.id, plannedStart: days[i], formulaId: lot.formula?.id ?? null, shares: b.shares.map(s => ({ lotId: s.key, rolls: s.rolls, kg: s.kg })) })) },
    notes: [
      ...(lot.formula ? [`Formula: ${lot.formula.from}.`] : ["No approved formula is on file for this colour, so it must be chosen before dyeing."]), ...(lot.labDipPending ? ["The lab dip is not approved yet, so dyeing cannot start."] : []),
      ...full.map(d => `${m.name} is over-booked on ${sayDay(d)}.`), ...(late.length ? [`That is after its date, ${sayDay(lot.due!)}.`] : []), ...(small ? [`A batch is smaller than ${m.name} likes (${kg(m.minLoad!)}).`] : []), ...(m.down ? [`${m.name} is stopped now.`] : []), ...(days.includes(null) ? ["No free day was found, so a batch has no day yet."] : []),
    ],
    summary: `Plan ${plan.batches.length === 1 ? "one batch" : `${plan.batches.length} batches`} for dye lot ${lot.no} on ${m.name}: ${size.map((q, i) => `${kg(q)}${days[i] ? ` on ${sayDay(days[i]!)}` : ""}`).join(", ")}.`,
  });
}

export function recordCheck(r: Of<"record_check">, w: { batches: WorldBatch[]; reportCheck: string }): Outcome {
  if (r.check.replace(/\s+/g, " ").toLowerCase() === w.reportCheck.toLowerCase()) return no("A testing report is recorded on the dye lot's own page, with its figures.");
  const got = batchOf(w.batches.filter(b => b.status !== "Planned" && b.status !== "Cancelled"), r.batch);
  if (got.ok === false) return no(got.error);
  const b = got.row;
  return one({
    method: "POST", path: `/api/production/batches/${b.id}/checks`, body: { name: r.check, result: r.result, ...(r.value ? { value: r.value } : {}), ...(r.note ? { note: r.note } : {}) },
    notes: r.result === "Pass" ? ["The latest result counts: a pass clears an earlier fail or hold of the same check."] : ["The goods of this batch cannot be delivered while this stands."],
    summary: `Record ${r.check}: ${r.result}${r.value ? ` (${r.value})` : ""} on ${b.no}${b.lot ? `, dye lot ${b.lot}` : ""}.`,
  });
}

export function orderChemicals(r: Of<"order_chemicals">, w: { orders: WorldOrder[]; today: string }): Outcome {
  if (!w.orders.length) return no("Nothing is below its minimum, so there is nothing to order.");
  let groups = w.orders;
  if (r.supplier) { const s = pick(w.orders.filter(o => o.supplierId), r.supplier, o => o.supplier, "suppliers with something to order"); if (s.ok === false) return no(s.error); groups = [s.row]; }
  if (r.items?.length) {
    const all = groups.flatMap(g => g.lines), want = new Set<string>();
    for (const i of r.items) { const got = pick(all, i, l => l.item, "items to reorder"); if (got.ok === false) return no(got.error); want.add(got.row.itemId); }
    groups = groups.map(g => ({ ...g, lines: g.lines.filter(l => want.has(l.itemId)) })).filter(g => g.lines.length);
  }
  const left: string[] = [], changes: Prepared[] = [];
  for (const g of groups) {
    if (!g.supplierId || g.refused) { left.push(`${g.lines.map(l => l.item).join(", ")}: ${g.refused ?? "no supplier is linked to it"}.`); continue; }
    const good = g.lines.filter(l => l.line), bad = g.lines.filter(l => !l.line);
    if (bad.length) left.push(`${bad.map(l => l.item).join(", ")}: ${g.supplier} has no price on record for ${bad.length === 1 ? "it" : "them"}.`);
    if (!good.length) continue;
    changes.push({
      method: "POST", path: "/api/trade-documents/purchase-orders", notes: [],
      body: { partyType: "Vendor", partyId: g.supplierId, partyLabel: g.supplier, issueDate: w.today, memo: REORDER_MEMO, lines: good.map(l => l.line) },
      summary: short(`Order from ${g.supplier}: ${good.map(l => l.text).join(", ")}.`),
    });
  }
  if (!changes.length) return no(`Nothing could be prepared. ${left.join(" ")} Use Reorder instead.`);
  if (changes.length > 5) return no(`That is ${changes.length} suppliers. Name one, or use Reorder.`);
  return { ok: true, changes, left };
}

// ── the card ──

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
const rows = (v: unknown) => (Array.isArray(v) ? v : []).map(obj);
const PO_KEYS = ["partyType", "partyId", "partyLabel", "issueDate", "memo", "lines"], LINE_KEYS = ["itemId", "accountId", "description", "qty", "rate", "amount", "taxRateId", "orderUom", "packLevel", "unitsPerOrderUnit", "supplierSkuId", "priceLevel", "priceUom", "unitsPerPriceUnit", "priceInput"];
const fromReorder = (b: Record<string, any>, called: (id: unknown) => string) => Object.keys(b).every(k => PO_KEYS.includes(k)) && b.memo === REORDER_MEMO && b.partyLabel === called(b.partyId)
  && rows(b.lines).length > 0 && rows(b.lines).every(l => Object.keys(l).every(k => LINE_KEYS.includes(k)) && !l.accountId && l.description === called(l.itemId) && Number(l.unitsPerOrderUnit) > 0);
/** The card of a dye house change, from the stored request, never from anyone's words about it. null for every other request. */
export function describeChange(method: string, path: string, body: unknown, names: Record<string, string>): PlainRequest | null {
  if (method !== "POST") return null;
  const b = obj(body), called = (id: unknown) => names[String(id ?? "").toLowerCase()] ?? "Not found", on = (d: unknown) => (typeof d === "string" ? sayDay(d) : "No day"), of = path.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0];
  if (CHANGES.move_batch.route.test(path) || CHANGES.save_job.route.test(path)) {
    const moves = rows(b.moves), was = moves.some(m => m.was);
    if (!moves.length) return null;
    return { title: moves.length === 1 ? "Move a planned batch" : `Move ${moves.length} planned batches`, fields: [], tables: [{ label: "", columns: ["Batch", ...(was ? ["Now"] : []), "New day", "New machine"], rows: moves.map(m => [called(m.id), ...(was ? [`${on(obj(m.was).day)}, ${called(obj(m.was).workCentreId)}`] : []), on(m.day), called(m.workCentreId)]), more: 0 }] };
  }
  if (CHANGES.plan_batches.route.test(path)) {
    const bs = rows(b.batches), kgOf = (x: Record<string, any>) => kg(rows(x.shares).reduce((s, y) => s + (Number(y.kg) || 0), 0));
    return { title: `Plan ${bs.length === 1 ? "a batch" : `${bs.length} batches`} for dye lot ${called(of)}`, fields: [], tables: [{ label: "", columns: ["Batch", "Machine", "Day", "Weight", "Formula"], rows: bs.map((x, i) => [String(i + 1), called(x.workCentreId), on(x.plannedStart), kgOf(x), x.formulaId ? called(x.formulaId) : "To choose"]), more: 0 }] };
  }
  if (CHANGES.record_check.route.test(path)) return { title: "Record a check on a batch", fields: [{ label: "Batch", value: called(of) }, { label: "Check", value: String(b.name ?? "") }, { label: "Result", value: String(b.result ?? "") }, ...(b.value ? [{ label: "Reading", value: String(b.value) }] : []), ...(b.note ? [{ label: "Note", value: String(b.note) }] : [])], tables: [] };
  // Only an order exactly as orderChemicals makes it. One that says anything else (a currency, another supplier's name, an account) gets the ordinary card, which shows every field.
  if (CHANGES.order_chemicals.route.test(path) && fromReorder(b, called)) {
    const ls = rows(b.lines), total = ls.reduce((s, l) => s + (Number(l.amount) || 0), 0), taxed = ls.some(l => l.taxRateId);
    return { title: "Create a purchase order", fields: [{ label: "Supplier", value: called(b.partyId) }, { label: "Order date", value: on(b.issueDate) }, { label: "Total before tax", value: total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }, { label: "Memo", value: String(b.memo) }],
      tables: [{ label: "", columns: ["Item", "Quantity", "In stock units", "Rate", "Amount", ...(taxed ? ["Tax"] : [])], rows: ls.slice(0, 50).map(l => [called(l.itemId), `${l.qty} ${l.orderUom ?? ""}`.trim(), String(Math.round(Number(l.qty) * Number(l.unitsPerOrderUnit) * 1e6) / 1e6), String(l.rate), String(l.amount), ...(taxed ? [l.taxRateId ? called(l.taxRateId) : "None"] : [])]), more: Math.max(0, ls.length - 50) }] };
  }
  return null;
}

// ── the tool ──

export const CHANGE_TOOL_NAME = "prepare_dyeing_change";
export const changeTool = {
  type: "function" as const,
  function: {
    name: CHANGE_TOOL_NAME,
    description:
      "Prepare a change to dye house work, from NAMES. It finds the records, works the change out and shows the user a card with an Apply button; nothing changes until they press it. Do not look anything up first and do not ask for ids. " +
      "move_batch {batch, day?, machine?}: move a planned batch; batch is its number, or its dye lot. save_job {job}: a job that is late or will miss its date; it finds the move that helps by itself, so do not name a machine or day. " +
      "plan_batches {dyeLot, machine, day?}: put a dye lot's unplanned weight on a machine; without a day it takes the first free one. record_check {batch, check, result, value?, note?}: result is Pass, Fail or Hold, exactly as the user said it. " +
      "order_chemicals {supplier?, items?}: purchase orders for what Reorder suggests, one per supplier. If it answers with a question or a refusal, pass that on in its own words.",
    parameters: {
      type: "object", additionalProperties: false, required: ["change"],
      properties: {
        change: { type: "string", enum: [...CHANGE_KINDS] }, batch: { type: "string" }, day: { type: "string", description: "YYYY-MM-DD" }, machine: { type: "string" }, job: { type: "string", description: "The dye lot or job name, as on Dates at Risk." }, dyeLot: { type: "string" },
        check: { type: "string", description: "What was checked, e.g. Colour." }, result: { type: "string", enum: ["Pass", "Fail", "Hold"] }, value: { type: "string", description: "The reading, when one was given." }, note: { type: "string" },
        supplier: { type: "string" }, items: { type: "array", items: { type: "string" } },
      },
    },
  },
};
