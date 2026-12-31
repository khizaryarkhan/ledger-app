/**
 * Where the dye house agents' figures come from. READ-ONLY. Each dataset is read through the same function as the screen that shows it, so
 * a report here and that screen cannot disagree; then every record gets its shade, order and dye lot so it can be split and opened.
 */

import { db } from "@/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { apItems, dyeLots, inventoryLots, inventoryMovements, loadChecks, parties, processBatches, processBatchLots, productionDowntime, workCentres } from "@/db/schema";
import { finishedBatches } from "@/lib/dyeing/reports-server";
import { usageFromSnapshot } from "@/lib/dyeing/consumption";
import { expiryHorizon } from "@/lib/dyeing/expiry";
import { JOB_STAGE_LABELS } from "@/lib/dyeing/job-flow";
import { jobBoard } from "@/lib/dyeing/job-flow-server";
import { lateForecast } from "@/lib/dyeing/late-server";
import { RERUN_REASONS } from "@/lib/dyeing/loss";
import { ordersOfLots } from "@/lib/dyeing/order-links";
import { shadeByBatch } from "@/lib/dyeing/preflight-server";
import { judge, missCause } from "@/lib/dyeing/rft";
import { rftLoads } from "@/lib/dyeing/rft-server";
import { kindOf } from "@/lib/inventory/item-kinds";
import { DOWNTIME_REASONS } from "@/lib/inventory/production-performance";
import { reorderSuggestions } from "@/lib/inventory/reorder-server";
import type { DatasetId } from "@/lib/pax/dyeing/catalog";
import type { Fact } from "@/lib/pax/dyeing/engine";

const num = (v: unknown) => Number(v ?? 0);
const orNull = (v: unknown) => (v == null ? null : Number(v));
const dayOf = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const LIMIT = 20_000;
export type FactInput = { orgId: string; from: string; to: string; today: string; tz: number };
export type Facts = { facts: Fact[]; notes: string[]; /** When the money is not in the currency of the books. */ currency?: string };

/** Everything a batch can be split by, for any set of batches. */
async function tagsOf(orgId: string, ids: string[]) {
  if (!ids.length) return new Map<string, { dims: Record<string, string | null>; href: string }>();
  const [rows, shades, shares] = await Promise.all([
    db.select({ id: processBatches.id, no: processBatches.batchNo, dyeLotId: processBatches.dyeLotId, lot: dyeLots.dyeLotNo, machine: workCentres.name, customer: parties.name, operator: processBatches.operator, snap: processBatches.formulaSnapshot })
      .from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId)).leftJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
      .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, ids))),
    shadeByBatch(orgId, ids),
    db.select({ batchId: processBatchLots.batchId, lotId: processBatchLots.lotId }).from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, ids))),
  ]);
  const orders = await ordersOfLots(orgId, [...new Set(shares.map(s => s.lotId))]), of = new Map<string, Set<string>>();
  for (const s of shares) { const o = orders.get(s.lotId); if (o) (of.get(s.batchId) ?? of.set(s.batchId, new Set()).get(s.batchId)!).add(o.customerRef ? `${o.customerRef} (${o.orderNo})` : o.orderNo); }
  return new Map(rows.map(r => {
    const s = shades.get(r.id), f = r.snap as { code?: string; name?: string } | null;
    return [r.id, {
      href: r.dyeLotId ? `/supply-chain/dye-lots/${r.dyeLotId}` : "/supply-chain/loads",
      dims: {
        batch: r.no ?? "Batch", machine: r.machine, customer: r.customer, operator: r.operator?.trim() || null, formula: f?.code ? `${f.code}${f.name ? ` ${f.name}` : ""}` : null, dye_lot: r.lot,
        shade: s?.name ?? null, colour: s?.colour ?? null, depth: s?.depth ?? null, order: of.has(r.id) ? [...of.get(r.id)!].sort().join(", ") : null,
      },
    }] as const;
  }));
}
type Tags = Awaited<ReturnType<typeof tagsOf>>;
const tagged = (tags: Tags, id: string) => tags.get(id) ?? { href: "/supply-chain/loads", dims: { batch: "Batch" } as Record<string, string | null> };

async function finished(i: FactInput) {
  const got = await finishedBatches(i.orgId, i.from, i.to), tags = await tagsOf(i.orgId, got.rows.map(r => r.id)), rowOf = new Map(got.rows.map(r => [r.id, r]));
  const notes = [
    ...(got.withoutFigures ? [`${got.withoutFigures} finished batch${got.withoutFigures === 1 ? " has" : "es have"} no weights recorded and cannot be counted.`] : []),
    ...(got.truncated ? [`Only the first ${got.limit} batches of the period are counted. Choose a shorter period.`] : []),
  ];
  return { ...got, tags, rowOf, notes };
}
const READERS: Record<DatasetId, (i: FactInput) => Promise<Facts>> = {
  async batches(i) {
    const f = await finished(i), mine = f.facts.filter(x => !x.rework);
    return {
      notes: f.notes,
      facts: mine.map(x => { const t = tagged(f.tags, x.id), c = x.ingredientCost ?? null; return {
        ref: t.dims.batch!, href: t.href, day: dayOf(f.rowOf.get(x.id)!.endedAt), uom: x.uom ?? "", uncosted: c == null, dims: { ...t.dims, kind: x.rerunReason ? "Re-dye" : "First time" },
        n: {
          batches: 1, in: x.inQty, out: x.outQty, loss: x.inQty - x.outQty, hours: x.hours == null ? null : Math.round(x.hours * 1e4) / 1e4, timedOut: x.hours == null ? null : x.outQty, stopped: x.downtimeMinutes / 60,
          fill: x.maxLoad ? x.inQty / x.maxLoad : null, fillOf: x.maxLoad ? 1 : null, dyeCost: c, costedOut: c == null ? null : x.outQty, runCost: x.serviceCost ?? null,
        },
      }; }),
    };
  },
  async redyes(i) {
    const f = await finished(i), mine = f.facts.filter(x => !x.rework);
    return {
      notes: f.notes,
      facts: mine.map(x => { const t = tagged(f.tags, x.id), again = !!x.rerunReason; return {
        ref: t.dims.batch!, href: t.href, day: dayOf(f.rowOf.get(x.id)!.endedAt), uom: x.uom ?? "", uncosted: again && (x.ingredientCost == null || x.serviceCost == null), dims: { ...t.dims, cause: again ? (RERUN_REASONS as Record<string, string>)[x.rerunReason!] ?? x.rerunReason : null },
        n: { redyes: again ? 1 : 0, redyedIn: again ? x.inQty : null, firstTime: again ? 0 : 1, redyeCost: again && (x.ingredientCost != null || x.serviceCost != null) ? (x.ingredientCost ?? 0) + (x.serviceCost ?? 0) : null },
      }; }),
    };
  },
  async returns(i) {
    const f = await finished(i), mine = f.facts.filter(x => x.rework);
    const whose: Record<string, string> = { dyer: "Ours", exporter: "The customer's" };
    return {
      notes: f.notes,
      facts: mine.map(x => { const t = tagged(f.tags, x.id), r = f.rowOf.get(x.id)!; return {
        ref: t.dims.batch!, href: t.href, day: dayOf(r.endedAt), uom: x.uom ?? "", uncosted: x.ingredientCost == null || x.serviceCost == null, dims: { ...t.dims, fault: whose[r.fault ?? ""] ?? "Not decided" },
        n: { batches: 1, in: x.inQty, out: x.outQty, cost: x.ingredientCost == null && x.serviceCost == null ? null : (x.ingredientCost ?? 0) + (x.serviceCost ?? 0) },
      }; }),
    };
  },
  async rft(i) {
    const { loads, truncated } = await rftLoads(i.orgId, sql`${processBatches.endedAt} >= ${i.from}::date and ${processBatches.endedAt} < (${i.to}::date + 1)`), tags = await tagsOf(i.orgId, loads.map(l => l.id));
    return {
      notes: ["A batch dyed again later still counts as a miss in the period it was first finished, so this figure can fall after the period ends.", ...(truncated ? ["Only the first 5000 batches of the period are counted. Choose a shorter period."] : [])],
      facts: loads.map(l => { const t = tagged(tags, l.id), v = judge(l), c = missCause(l); return {
        ref: t.dims.batch!, href: t.href, day: l.endedDay, uom: "", dims: { ...t.dims, cause: c ? (RERUN_REASONS as Record<string, string>)[c] ?? "Failed a check" : null },
        n: { judged: v === "pending" ? 0 : 1, right: v === "right" ? 1 : 0, missed: v === "miss" ? 1 : 0, waiting: v === "pending" ? 1 : 0 },
      }; }),
    };
  },
  async checks(i) {
    const rows = await db.select().from(loadChecks).where(and(eq(loadChecks.orgId, i.orgId), sql`${loadChecks.checkedAt} >= ${i.from}::date and ${loadChecks.checkedAt} < (${i.to}::date + 1)`)).limit(LIMIT);
    const tags = await tagsOf(i.orgId, [...new Set(rows.map(r => r.batchId))]);
    return { notes: [], facts: rows.map(r => { const t = tagged(tags, r.batchId); return {
      ref: t.dims.batch!, href: t.href, day: dayOf(r.checkedAt), uom: "", dims: { ...t.dims, check: r.name, result: r.result }, extra: { value: r.value },
      n: { checks: 1, passed: r.result === "Pass" ? 1 : 0, failed: r.result === "Fail" ? 1 : 0, held: r.result === "Hold" ? 1 : 0 },
    }; }) };
  },
  async stoppages(i) {
    const rows = await db.select({ d: productionDowntime, machine: workCentres.name }).from(productionDowntime).innerJoin(workCentres, eq(workCentres.id, productionDowntime.workCentreId))
      .where(and(eq(productionDowntime.orgId, i.orgId), sql`${productionDowntime.startedAt} < (${i.to}::date + 1)`, sql`coalesce(${productionDowntime.endedAt}, now()) > ${i.from}::date`)).limit(LIMIT);
    const now = Date.now(), lo = Date.parse(`${i.from}T00:00:00Z`), hi = Date.parse(`${i.to}T00:00:00Z`) + 86_400_000, stamp = (d: Date) => `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
    const running = rows.filter(r => !r.d.endedAt && +r.d.startedAt <= now).length;
    return {
      notes: running ? [`${running} stoppage${running === 1 ? " is" : "s are"} still open and counted up to now.`] : [],
      facts: rows.flatMap(({ d, machine }) => {
        const start = Math.max(+d.startedAt, lo), end = Math.min(d.endedAt ? +d.endedAt : now, hi, now);   // hours still to come have not been lost
        if (end <= start) return [];
        const why = DOWNTIME_REASONS.find(x => x.code === d.reason);
        return [{ ref: `${machine}, ${stamp(d.startedAt)}`, href: "/supply-chain/schedule", day: new Date(start).toISOString().slice(0, 10), uom: "", dims: { machine, reason: why?.label ?? d.reason, planned: why ? (why.planned ? "Planned" : "Not planned") : null },
          extra: { from: stamp(d.startedAt), to: d.endedAt ? stamp(d.endedAt) : "Still stopped" }, n: { stoppages: 1, hours: (end - start) / 3_600_000 } }];
      }),
    };
  },
  async progress(i) {
    const board = await jobBoard(i.orgId, false), waiting = board.waiting.reduce((s, l) => s + l.freeKg, 0);
    return {
      notes: [...(board.waiting.length ? [`${Math.round(waiting * 100) / 100} kg received and not yet in a dye lot is not included.`] : []), ...(board.loose.length ? [`${board.loose.length} batch${board.loose.length === 1 ? "" : "es"} planned without a dye lot ${board.loose.length === 1 ? "is" : "are"} not included.`] : [])],
      facts: board.jobs.map(j => ({
        ref: j.dyeLotNo, href: `/supply-chain/dye-lots/${j.id}`, day: null, uom: "kg",
        dims: { dye_lot: j.dyeLotNo, stage: JOB_STAGE_LABELS[j.flow.stage], customer: j.partyName, shade: j.shade, colour: j.colour, depth: j.depth, machine: j.machines.join(", ") || null, order: j.orders.map(o => (o.customerRef ? `${o.customerRef} (${o.no})` : o.no)).join(", ") || null },
        extra: { due: j.expectedDate, next: j.flow.next?.label ?? null, why: j.flow.stops.join(" ") || null }, n: { lots: 1, kg: j.kg, delivered: j.deliveredKg, stopped: j.flow.stops.length ? 1 : 0 },
      })),
    };
  },
  async at_risk(i) {
    const f = await lateForecast(i.orgId, i.today, i.tz), status = { late: "Late already", will: "Will miss its date", tight: "No day to spare", ok: "On time" }, what = { lot: "Dye lot", goods: "Goods not planned", order: "Order waiting for fabric" };
    return {
      notes: [
        ...(f.noDate ? [`${f.noDate} open job${f.noDate === 1 ? " has" : "s have"} no date and cannot be judged.`] : []),
        `Counts ${f.pace.dyeToDone + f.pace.doneToOut} days after dyeing${f.pace.basis === "assumed" ? ", which is a guess until 5 batches have been dyed and delivered here" : ""}.`,
        ...(f.noHours ? ["The machines have no working hours set, so queues are not counted."] : []),
      ],
      facts: f.jobs.map(j => ({
        ref: j.name, href: j.href.startsWith("/supply-chain/my-work") ? "/supply-chain/late" : j.href, day: j.due, uom: "kg", dims: { status: status[j.status], customer: j.customer, shade: j.shade, colour: j.colour, depth: j.depth, what: what[j.kind] },
        extra: { due: j.due, ready: j.ready, why: j.causes.join(" ") || null, fix: j.fixes[0]?.text ?? null }, n: { jobs: 1, kg: j.kg, daysLate: j.daysOver },
      })),
    };
  },
  async consumption(i) {
    // Used up when the bath was drained, or when the batch finished: the date its entry carries.
    const used = sql`coalesce(${processBatches.drainedAt}, ${processBatches.endedAt})`;
    const rows = await db.select({ id: processBatches.id, snap: processBatches.formulaSnapshot, additions: processBatches.additions, consumedAt: processBatches.consumedAt, drainedAt: processBatches.drainedAt, endedAt: processBatches.endedAt }).from(processBatches)
      .where(and(eq(processBatches.orgId, i.orgId), sql`${used} >= ${i.from}::date and ${used} < (${i.to}::date + 1)`, sql`(${processBatches.formulaSnapshot} is not null or ${processBatches.additions} is not null)`)).limit(5001);
    const done = rows.slice(0, 5000).filter(r => r.consumedAt), ids = done.map(r => r.id), waiting = rows.length - rows.filter(r => r.consumedAt).length;
    const [tags, moves] = await Promise.all([tagsOf(i.orgId, ids), ids.length ? db.select({ batchId: inventoryMovements.refId, itemId: inventoryMovements.itemId, name: apItems.name, uom: apItems.baseUom, qty: sql<string>`sum(-${inventoryMovements.qty})`, cost: sql<string>`sum(abs(${inventoryMovements.totalCost}))` })
      .from(inventoryMovements).innerJoin(apItems, eq(apItems.id, inventoryMovements.itemId)).where(and(eq(inventoryMovements.orgId, i.orgId), eq(inventoryMovements.refType, "ProcessLoad"), inArray(inventoryMovements.refId, ids)))
      .groupBy(inventoryMovements.refId, inventoryMovements.itemId, apItems.name, apItems.baseUom) : []]);
    const issued = new Map<string, typeof moves>();
    for (const m of moves) issued.get(m.batchId!)?.push(m) ?? issued.set(m.batchId!, [m]);
    return {
      notes: [...(waiting ? [`${waiting} batch${waiting === 1 ? "" : "es"} in this period ${waiting === 1 ? "has" : "have"} not had the chemicals taken from stock yet, so ${waiting === 1 ? "it is" : "they are"} not included.`] : []), ...(rows.length > 5000 ? ["Only the first 5000 batches are counted. Choose a shorter period."] : [])],
      facts: done.flatMap(r => {
        const t = tagged(tags, r.id), std = new Map(usageFromSnapshot(r.snap as any).map(u => [u.itemId, u])), out = issued.get(r.id) ?? [];
        const added = new Map<string, number>(); for (const a of (Array.isArray(r.additions) ? r.additions : []) as { itemId: string; qty: number }[]) added.set(a.itemId, (added.get(a.itemId) ?? 0) + num(a.qty));
        return [...new Set([...std.keys(), ...out.map(o => o.itemId)])].map((itemId): Fact => {
          const o = out.find(x => x.itemId === itemId), s = std.get(itemId), standard = s?.qty ?? 0, actual = num(o?.qty), variance = actual - standard, cost = num(o?.cost);
          return { ref: t.dims.batch!, href: t.href, day: dayOf(r.drainedAt ?? r.endedAt), uom: o?.uom ?? s?.baseUom ?? "", dims: { ...t.dims, item: o?.name ?? s?.itemName ?? null },
            n: { standard, actual, added: added.get(itemId) ?? 0, variance: Math.abs(variance) < 1e-6 ? 0 : variance, cost, varianceCost: actual > 0 ? (cost / actual) * variance : null } };
        });
      }),
    };
  },
  async stock(i) {
    const [items, lots] = await Promise.all([
      db.select().from(apItems).where(and(eq(apItems.orgId, i.orgId), eq(apItems.customerMaterial, false))),
      db.select({ itemId: inventoryLots.itemId, expired: sql<string>`sum(case when ${inventoryLots.expiryDate} < ${i.today}::date then ${inventoryLots.remainingQty} else 0 end)`, soon: sql<string>`sum(case when ${inventoryLots.expiryDate} >= ${i.today}::date and ${inventoryLots.expiryDate} <= ${expiryHorizon(i.today)}::date then ${inventoryLots.remainingQty} else 0 end)` })
        .from(inventoryLots).where(and(eq(inventoryLots.orgId, i.orgId), isNull(inventoryLots.ownerPartyId), sql`${inventoryLots.remainingQty} > 0`)).groupBy(inventoryLots.itemId),
    ]);
    const lotOf = new Map(lots.map(l => [l.itemId, l]));
    return { notes: [], facts: items.filter(x => kindOf(x.productType).tracked && (x.status !== "Inactive" || num(x.onHandQty) > 0)).map(x => {
      const on = num(x.onHandQty), min = num(x.minOhQty), l = lotOf.get(x.id);
      return { ref: x.name, href: "/accounting/products", day: null, uom: x.baseUom ?? "", dims: { item: x.name, category: x.category, level: on <= 1e-6 ? "Out of stock" : min > 0 && on < min ? "Below minimum" : min > 0 ? "Enough" : "No minimum set" },
        n: { items: 1, onHand: on, minimum: min || null, below: min > on ? min - on : 0, expired: num(l?.expired), expiring: num(l?.soon), value: num(x.invValue) } };
    }) };
  },
  async reorder(i) {
    const { groups } = await reorderSuggestions([i.orgId]), currencies = new Set(groups.map(g => g.currency).filter(Boolean)), rows = groups.flatMap(g => g.rows.map(r => ({ ...r, supplier: g.supplierName })));
    // Prices in different currencies are never added.
    const mix = currencies.size > 1, urgency: Record<string, string> = { stocked_out: "Out of stock" };
    return {
      ...(currencies.size === 1 ? { currency: [...currencies][0]! } : {}),
      notes: [...(mix ? ["Suppliers price in different currencies, so no estimated cost is shown."] : []), ...(rows.some(r => r.estimatedCost == null) ? ["Some items have no supplier price, so the estimated cost is not complete."] : [])],
      facts: rows.map(r => ({ ref: r.name, href: "/supply-chain/reorder", day: null, uom: r.baseUom ?? "", dims: { item: r.name, supplier: r.supplier, urgency: urgency[r.urgency] ?? "Below minimum" },
        n: { items: 1, available: r.available, shortfall: r.shortfall, suggested: orNull(r.suggestedQty), estCost: mix ? null : orNull(r.estimatedCost) } })),
    };
  },
};

export const readFacts = (dataset: DatasetId, i: FactInput): Promise<Facts> => READERS[dataset](i);
