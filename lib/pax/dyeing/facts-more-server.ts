/**
 * Where the Planning, Lab, Costing and Dispatch agents' figures come from. READ-ONLY, and each through the same function as the screen that
 * shows it (see facts-server.ts, which holds the other agents' half).
 */

import { db } from "@/db";
import { and, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { apItems, colourApprovals, customerDeliveries, customerDeliveryLines, dyeSamples, formulaLines, formulas, inventoryLots, labDips, parties, processBatches, shades } from "@/db/schema";
import { SAMPLE_STAGE } from "@/lib/dyeing/samples";
import { DECISION_LABEL, DIP_REASONS } from "@/lib/dyeing/lab-dips";
import { BLOCKED_TEXT } from "@/lib/dyeing/delivery";
import { deliverableFor, listDeliveries } from "@/lib/dyeing/delivery-server";
import { listApprovals } from "@/lib/dyeing/lab-dips-server";
import { marginReport } from "@/lib/dyeing/margin-server";
import { ON_TIME_LABELS } from "@/lib/dyeing/on-time";
import { onTimeReport } from "@/lib/dyeing/on-time-server";
import { COLOUR_STATE_LABELS } from "@/lib/dyeing/orders";
import { listOrders } from "@/lib/dyeing/orders-server";
import { RERUN_REASONS } from "@/lib/dyeing/loss";
import { finishedBatches } from "@/lib/dyeing/reports-server";
import { openSamples } from "@/lib/dyeing/samples-server";
import { dyeSettings } from "@/lib/dyeing/preflight-server";
import { sayDay } from "@/lib/dyeing/morning";
import { scheduleBoard, scheduleFacts } from "@/lib/dyeing/schedule-server";
import { listFormulas } from "@/lib/formulas/formula-server";
import type { MORE_DATASETS } from "@/lib/pax/dyeing/catalog-more";
import { addDays, type Fact } from "@/lib/pax/dyeing/engine";
import type { FactInput, Facts } from "@/lib/pax/dyeing/facts-server";
import { ingredientFacts } from "@/lib/pax/dyeing/ingredients-server";
import { tagged, tagsOf } from "@/lib/pax/dyeing/tags-server";

const num = (v: unknown) => Number(v ?? 0);
const DAY = 86_400_000;
const orderName = (o: { orderNo: string; customerRef: string | null }) => (o.customerRef ? `${o.customerRef} (${o.orderNo})` : o.orderNo);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The shades each formula is approved for now. */
async function shadesOfFormulas(orgId: string) {
  const rows = await db.select({ id: colourApprovals.formulaId, shade: shades.name }).from(colourApprovals).innerJoin(shades, eq(shades.id, colourApprovals.shadeId)).where(and(eq(colourApprovals.orgId, orgId), isNull(colourApprovals.withdrawnOn)));
  const of = new Map<string, Set<string>>();
  for (const r of rows) (of.get(r.id) ?? of.set(r.id, new Set()).get(r.id)!).add(r.shade);
  return (id: string) => (of.has(id) ? [...of.get(id)!].sort().join(", ") : null);
}
const formulaName = (f: { code: string; version: number; name: string | null }) => `${f.code} v${f.version}${f.name ? ` ${f.name}` : ""}`;

export const MORE_READERS: Record<keyof typeof MORE_DATASETS, (i: FactInput) => Promise<Facts>> = {
  async plan(i) {
    // Stock is only looked at for batches near enough to buy for; for the rest nobody knows yet, which is not the same as "enough".
    const horizon = addDays(i.today, (await dyeSettings(i.orgId)).chemLeadDays);
    const { machines, batches } = await scheduleFacts(i.orgId, i.tz), live = batches.filter(b => b.status !== "Done"), tags = await tagsOf(i.orgId, live.map(b => b.id)), wc = new Map(machines.map(m => [m.id, m]));
    const undated = live.filter(b => !b.day).length, unchecked = live.filter(b => b.status === "Planned" && !b.short && !(b.day && b.day <= horizon)).length;
    return {
      notes: [...(undated ? [`${undated} planned batch${undated === 1 ? " has" : "es have"} no day yet.`] : [])],
      ...(unchecked ? { about: { short: `Dyes and chemicals are checked only for batches planned up to ${sayDay(horizon)}; ${unchecked} ${unchecked === 1 ? "is" : "are"} later or without a day.` } } : {}),
      facts: live.map(b => {
        const t = tagged(tags, b.id), m = wc.get(b.workCentreId);
        const state = b.status === "Running" ? (b.drained ? "Finishing" : "On the machine") : !b.day ? "No day yet" : b.day < i.today ? "Its day has passed" : "Planned";
        return { ref: t.dims.batch!, href: "/supply-chain/schedule", day: b.day, uom: b.uom ?? "", dims: { ...t.dims, state },
          extra: { missing: [b.noFormula ? "Formula" : "", ...(b.short ?? [])].filter(Boolean).join(", ") || null, due: b.day, wanted: b.promisedDate },
          n: { batches: 1, kg: b.qty, hours: m?.cycleHours ?? null, noFormula: b.noFormula ? 1 : 0, short: b.short?.length ? 1 : b.status === "Planned" && !(b.day && b.day <= horizon) ? null : 0 } };
      }),
    };
  },
  async capacity(i) {
    const days = Math.round((Date.parse(i.to) - Date.parse(i.from)) / DAY) + 1, board = await scheduleBoard(i.orgId, i.from, days, i.tz), blind = board.machines.filter(m => m.hoursPerDay == null);
    return {
      notes: [...(blind.length ? [`No working hours are set for ${blind.map(m => m.name).join(", ")}, so there is nothing to measure ${blind.length === 1 ? "it" : "them"} against.`] : []), "Every day counts as a working day."],
      facts: board.machines.flatMap(m => m.cells.map((c): Fact => ({
        ref: `${m.name}, ${c.day}`, href: "/supply-chain/schedule", day: c.day, uom: "", dims: { machine: m.name },
        n: { booked: c.bookedHours, bookedOf: c.availableHours == null ? null : c.bookedHours, available: c.availableHours, free: c.availableHours == null ? null : Math.max(0, c.availableHours - c.bookedHours), over: c.over ? 1 : 0 },
      }))),
    };
  },
  async samples(i) {
    const rows = await openSamples(i.orgId);
    return { notes: [], facts: rows.map(s => ({
      ref: s.sampleNo, href: `/supply-chain/samples?open=${s.id}`, day: null, uom: "",
      dims: { stage: SAMPLE_STAGE[s.stage], customer: s.partyName, shade: s.colour || null, colour: s.colourFamily, depth: s.depth, fabric: s.itemName ?? s.statedFabric, overdue: s.neededBy ? (s.neededBy < i.today ? "Yes" : "No") : null },
      extra: { due: s.neededBy, sent: s.sentOn, said: s.customerSaid?.text ?? null }, n: { samples: 1, dips: s.dips, refused: s.answered },
    })) };
  },
  async lab_dips(i) {
    const rows = await db.select({ d: labDips, no: dyeSamples.sampleNo, sampleId: dyeSamples.id, wanted: dyeSamples.colour, customer: parties.name, shade: shades.name, colour: shades.colour, depth: shades.depth }).from(labDips)
      .innerJoin(dyeSamples, eq(dyeSamples.id, labDips.sampleId)).innerJoin(parties, eq(parties.id, dyeSamples.partyId)).leftJoin(shades, eq(shades.id, dyeSamples.shadeId))
      .where(and(eq(labDips.orgId, i.orgId), inArray(labDips.decision, ["Approved", "Adjust", "Rejected"]), sql`${labDips.decidedOn} between ${i.from}::date and ${i.to}::date`));
    return { notes: [], facts: rows.map(({ d, ...r }) => ({
      ref: `${r.no}, round ${d.round}, option ${d.option}`, href: `/supply-chain/samples?open=${r.sampleId}`, day: d.decidedOn, uom: "",
      dims: { customer: r.customer, shade: r.shade ?? r.wanted, colour: r.colour, depth: r.depth, answer: DECISION_LABEL[d.decision], reason: d.reason ? DIP_REASONS[d.reason] ?? d.reason : null, round: String(d.round), sample: r.no },
      n: { answered: 1, approved: d.decision === "Approved" ? 1 : 0, adjust: d.decision === "Adjust" ? 1 : 0, rejected: d.decision === "Rejected" ? 1 : 0, ...(d.sentDate && d.decidedOn && d.decidedOn >= d.sentDate ? { waited: (Date.parse(d.decidedOn) - Date.parse(d.sentDate)) / DAY, timed: 1 } : { waited: null, timed: null }) },
    })) };
  },
  async approvals(i) {
    return { notes: [], facts: (await listApprovals(i.orgId)).map(a => ({
      ref: a.approvalNo, href: "/supply-chain/colour-approvals", day: a.approvedOn, uom: "", dims: { customer: a.partyName, shade: a.shade, colour: a.colour, depth: a.depth, state: a.withdrawnOn ? "Withdrawn" : "In force", fabric: [a.fabric, ...a.covers.map(c => c.name)].join(", "), formula: a.formula },
      extra: { on: a.approvedOn, withdrawn: a.withdrawnReason }, n: { approvals: 1 },
    })) };
  },
  async formulas(i) {
    const [rows, shadesFor] = await Promise.all([listFormulas(i.orgId), shadesOfFormulas(i.orgId)]);
    return { notes: rows.length >= 1000 ? ["Only the first 1000 are counted."] : [], facts: rows.map(f => ({
      ref: formulaName(f), href: "/supply-chain/formulas", day: null, uom: "", dims: { state: f.status, customer: f.partyName, shade: shadesFor(f.id), formula: formulaName(f) }, n: { formulas: 1, used: num(f.loadCount) },
    })) };
  },
  async recipes(i) {
    const [rows, shadesFor] = await Promise.all([
      db.select({ f: formulas, l: formulaLines, item: apItems.name, baseUom: apItems.baseUom, customer: parties.name }).from(formulaLines).innerJoin(formulas, eq(formulas.id, formulaLines.formulaId)).innerJoin(apItems, eq(apItems.id, formulaLines.itemId)).leftJoin(parties, eq(parties.id, formulas.partyId))
        .where(and(eq(formulaLines.orgId, i.orgId), eq(formulas.orgId, i.orgId), sql`${formulas.status} <> 'Retired'`)).orderBy(formulas.code, formulas.version, formulaLines.sortOrder).limit(20_000),
      shadesOfFormulas(i.orgId),
    ]);
    return { notes: [], facts: rows.map(({ f, l, item, baseUom, customer }) => ({
      ref: formulaName(f), href: "/supply-chain/formulas", day: null, uom: l.basis === "pct_weight" ? "% of weight" : `${l.unit ?? baseUom ?? ""} per litre`.trim(),
      dims: { formula: formulaName(f), item, step: l.step, shade: shadesFor(f.id), customer, state: f.status }, n: { amount: num(l.amount) },
    })) };
  },
  async job_cost(i) {
    const f = await finishedBatches(i.orgId, i.from, i.to), ids = f.rows.map(r => r.id), rowOf = new Map(f.rows.map(r => [r.id, r]));
    const [tags, used] = await Promise.all([tagsOf(i.orgId, ids), ingredientFacts(i.orgId, f.rows.filter(r => r.consumedAt).map(r => ({ id: r.id, snap: r.snapshot, additions: r.additions })))]);
    let unpriced = 0;
    const facts = f.facts.map(x => {
        const t = tagged(tags, x.id), dye = x.ingredientCost ?? null, run = x.serviceCost ?? null, any = dye != null || run != null;
        // A chemical the formula asks for and nobody used has no price here, so its batch has no standard rather than one too low.
        const lines = used.get(x.id) ?? [], priced = dye != null && lines.length > 0 && lines.every(l => l.actual > 0), over = priced ? lines.reduce((s, l) => s + (l.cost / l.actual) * l.variance, 0) : null;
        if (dye != null && over == null) unpriced++;
        return { ref: t.dims.batch!, href: t.href, day: new Date(rowOf.get(x.id)!.endedAt!).toISOString().slice(0, 10), uom: x.uom ?? "", uncosted: dye == null || run == null, dims: { ...t.dims, kind: x.rework ? "Rework of returned goods" : x.rerunReason ? `Re-dye: ${(RERUN_REASONS as Record<string, string>)[x.rerunReason] ?? x.rerunReason}` : "First time" },
          n: { batches: 1, out: x.outQty, dyeCost: dye, runCost: run, total: any ? (dye ?? 0) + (run ?? 0) : null, costedOut: any ? x.outQty : null, over, standard: over == null ? null : dye! - over } };
      });
    return {
      facts,
      notes: [...(f.withoutFigures ? [`${f.withoutFigures} finished batch${f.withoutFigures === 1 ? " has" : "es have"} no weights recorded and cannot be counted.`] : []), ...(f.truncated ? [`Only the first ${f.limit} batches of the period are counted. Choose a shorter period.`] : []), ...(unpriced ? [`${unpriced} batch${unpriced === 1 ? " has" : "es have"} a cost but no standard, because a chemical of the formula was not used or there is no formula. Standard and over standard leave ${unpriced === 1 ? "it" : "them"} out, so they do not add up to the cost of dyes and chemicals.`] : []), "There is no price list for a standard cost: standard means the formula's quantities at the prices really paid."],
    };
  },
  async margin(i) {
    const m = await marginReport(i.orgId, i.from, i.to), holes = m.total.uncostedLoads;
    return {
      notes: [...(holes ? [`${holes} of ${m.total.loads} batches have no cost on record, so the margin is higher here than it really is.`] : []), ...(m.truncated ? [`Only the first ${m.limit} batches are counted. Choose a shorter period.`] : [])],
      facts: m.rows.map(r => ({ ref: r.customerName, href: "/supply-chain/margin", day: null, uom: "", dims: { customer: r.customerName }, n: { revenue: r.revenue, credits: r.credits, cost: r.cost, margin: r.margin, net: r.revenue - r.credits, unbilled: r.unbilledCost } })),
    };
  },
  async ready(i) {
    const owners = await db.selectDistinct({ id: processBatches.ownerPartyId, name: parties.name }).from(processBatches).innerJoin(parties, eq(parties.id, processBatches.ownerPartyId)).where(and(eq(processBatches.orgId, i.orgId), eq(processBatches.status, "Done"), isNotNull(processBatches.actualOutQty)));
    const rows = (await Promise.all(owners.map(async o => (await deliverableFor(i.orgId, o.id!)).map(r => ({ ...r, customer: o.name }))))).flat().filter(r => r.remaining > 0.01), tags = await tagsOf(i.orgId, [...new Set(rows.map(r => r.batchId))]);
    return { notes: [], facts: rows.map(r => { const t = tagged(tags, r.batchId); return {
      ref: `${t.dims.dye_lot ?? r.lotNo ?? "Lot"}, ${r.itemName}`, href: "/supply-chain/customer-deliveries", day: null, uom: r.uom ?? "", dims: { ...t.dims, customer: r.customer, lot: r.lotNo, state: r.blocked ? capital(BLOCKED_TEXT[r.blocked]) : "Ready" },
      extra: { finished: r.endedAt ? new Date(r.endedAt).toISOString().slice(0, 10) : null }, n: { ready: r.available, held: r.blocked ? r.remaining : 0, lines: 1 },
    }; }) };
  },
  async deliveries(i) {
    const rows = (await listDeliveries(i.orgId, { from: i.from, to: i.to })).filter(d => d.status === "Posted"), ids = rows.map(r => r.id);
    // Weight per unit, so kg and metres on one delivery are never one figure.
    const parts = ids.length ? await db.select({ id: customerDeliveryLines.deliveryId, uom: apItems.baseUom, qty: sql<string>`sum(${customerDeliveryLines.qtyOut})` }).from(customerDeliveryLines).innerJoin(inventoryLots, eq(inventoryLots.id, customerDeliveryLines.lotId)).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
      .innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId)).where(and(eq(customerDeliveryLines.orgId, i.orgId), inArray(customerDeliveryLines.deliveryId, ids))).groupBy(customerDeliveryLines.deliveryId, apItems.baseUom) : [];
    return { notes: [], facts: rows.flatMap(d => parts.filter(p => p.id === d.id).map((p, k) => ({
      ref: d.deliveryNo ?? "Delivery", href: "/supply-chain/customer-deliveries", day: String(d.deliveryDate).slice(0, 10), uom: p.uom ?? "", dims: { customer: d.partyName, invoiced: !d.billableLines ? "Nothing to invoice" : d.invoiced ? "Invoiced" : d.invoicedLines ? "Part invoiced" : "Not invoiced" }, n: { deliveries: k ? 0 : 1, kg: num(p.qty) },
    }))) };
  },
  async on_time(i) {
    const r = await onTimeReport(i.orgId, i.today, null, null);
    return { notes: [], facts: r.lots.map(l => { const judged = ["on_time", "late", "overdue"].includes(l.status); return {
      ref: l.dyeLotNo, href: `/supply-chain/dye-lots/${l.id}`, day: l.expectedDate, uom: "", dims: { customer: l.customer, shade: l.shade, result: ON_TIME_LABELS[l.status] },
      extra: { due: l.expectedDate, final: l.finalDate, late: l.daysLate && judged ? String(l.daysLate) : null }, n: { lots: 1, judged: judged ? 1 : 0, onTime: l.status === "on_time" ? 1 : 0 },
    }; }) };
  },
  async orders(i) {
    return { notes: [], facts: (await listOrders(i.orgId)).filter(o => o.status !== "Cancelled").flatMap(o => o.colours.map(c => ({
      ref: `${orderName(o)}, ${c.shade}`, href: `/supply-chain/customer-orders/${o.id}`, day: c.expectedDate, uom: "kg", dims: { order: orderName(o), customer: o.partyName, shade: c.shade, colour: c.colour, depth: c.depth, state: COLOUR_STATE_LABELS[c.state] },
      extra: { due: c.expectedDate, next: c.steps[0]?.label ?? null }, n: { colours: 1, ordered: c.total.ordered, received: c.total.received, toCome: c.toCome, delivered: c.total.delivered },
    }))) };
  },
};
