/**
 * Dyehouse dashboard: what needs someone today. READ-ONLY. Every list is built from the same functions the screen
 * behind it uses, so the two cannot disagree. No money is shown.
 */

import { db } from "@/db";
import { and, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { apItems, inventoryLots, lossClaims, processBatches } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";
import { listLoads } from "@/lib/dyeing/batches-server";
import { deliverableFor, listDeliveries } from "@/lib/dyeing/delivery-server";
import { lossReport } from "@/lib/dyeing/tracking-server";
import { rftReport } from "@/lib/dyeing/rft-server";
import { scheduleFacts, tzOf } from "@/lib/dyeing/schedule-server";
import { addDay, machineCells } from "@/lib/dyeing/schedule";
import type { FormulaSnapshot } from "@/lib/formulas/formula";
import { openPromises } from "@/lib/dyeing/job-cards-server";
import { jobRisk } from "@/lib/dyeing/job-card";
import { expiryHorizon, expiryRisk } from "@/lib/dyeing/expiry";

/** Ingredients the planned batches of the next days need, against what of our own stock is free. */
async function shortages(orgId: string, until: string) {
  // A batch whose ingredients are already used up needs nothing more.
  const rows = await db.select({ batchNo: processBatches.batchNo, snapshot: processBatches.formulaSnapshot }).from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.status, ["Planned", "Running"]), isNull(processBatches.consumedAt),
      sql`${processBatches.plannedStart} <= ${until}::date`));
  const need = new Map<string, { name: string; uom: string | null; qty: number; batches: string[] }>();
  for (const r of rows) {
    for (const l of (r.snapshot as FormulaSnapshot | null)?.lines ?? []) {
      const n = need.get(l.itemId) ?? { name: l.itemName, uom: l.baseUom, qty: 0, batches: [] };
      n.qty = roundQty(n.qty + l.qty);
      if (r.batchNo && !n.batches.includes(r.batchNo)) n.batches.push(r.batchNo);
      need.set(l.itemId, n);
    }
  }
  if (!need.size) return [];
  // Our own stock only: a customer's lot is never an ingredient source.
  const lots = await db.select({ id: inventoryLots.id, itemId: inventoryLots.itemId, qty: inventoryLots.remainingQty }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.itemId, [...need.keys()]), isNull(inventoryLots.ownerPartyId), gt(inventoryLots.remainingQty, "0")));
  const held = lots.length ? await allocatedByLot(orgId, lots.map(l => l.id)) : new Map<string, number>();
  return [...need.entries()].flatMap(([itemId, n]) => {
    const free = roundQty(lots.filter(l => l.itemId === itemId).reduce((s, l) => s + Math.max(0, Number(l.qty) - (held.get(l.id) ?? 0)), 0));
    return n.qty - free > QTY_EPSILON ? [{ itemId, name: n.name, uom: n.uom, needed: n.qty, free, short: roundQty(n.qty - free), batches: n.batches }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** Our own lots with stock left that have expired or soon will. A customer's goods are never listed. */
async function expiringLots(orgId: string, today: string) {
  const rows = await db.select({
    id: inventoryLots.id, lotNo: inventoryLots.lotNo, name: apItems.name, uom: apItems.baseUom,
    qty: inventoryLots.remainingQty, expiryDate: inventoryLots.expiryDate,
  }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(inventoryLots.orgId, orgId), isNull(inventoryLots.ownerPartyId), gt(inventoryLots.remainingQty, "0"),
      lte(inventoryLots.expiryDate, expiryHorizon(today))));
  return rows.flatMap(r => {
    const risk = expiryRisk(r.expiryDate, today);
    return risk ? [{ lotId: r.id, lotNo: r.lotNo, name: r.name, uom: r.uom, qty: Number(r.qty), expiryDate: r.expiryDate!, risk }] : [];
  }).sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.name.localeCompare(b.name));
}

export async function dyehouseDashboard(orgId: string, today: unknown, tzRaw: unknown, preloaded?: Awaited<ReturnType<typeof listLoads>>) {
  if (typeof today !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new LedgerValidationError("Choose a date.");
  const tz = tzOf(tzRaw);
  const week = Array.from({ length: 7 }, (_, i) => addDay(today, i));

  const [{ machines, batches, stops }, loads, loss, claims, deliveries, rft, short, promised, expiring] = await Promise.all([
    scheduleFacts(orgId, tz), preloaded ?? listLoads(orgId), lossReport(orgId),
    db.select({ lotId: lossClaims.lotId }).from(lossClaims).where(and(eq(lossClaims.orgId, orgId), ne(lossClaims.status, "Withdrawn"))),
    listDeliveries(orgId), rftReport(orgId, addDay(today, -29), today), shortages(orgId, week[6]), openPromises(orgId), expiringLots(orgId, today),
  ]);

  // A promise needs someone when it is late, close, or the plan already runs past it.
  const promises = promised.flatMap(p => {
    const on = loads.filter(l => l.status !== "Cancelled" && l.sources.some(s => s.lotId === p.lotId));
    const open = on.filter(l => l.status === "Planned" || l.status === "Running");
    const risk = jobRisk(p.promisedDate, today, open.map(l => l.plannedStart));
    if (!risk) return [];
    const stands = !on.length ? "Not planned"
      : open.length ? open.map(l => `${l.batchNo} ${l.status === "Running" ? "running" : l.plannedStart ? "planned" : "no day"}`).join(", ")
      : "Finished, not delivered";
    return [{
      lotId: p.lotId, lot: `${p.lotNo ?? ""}${p.sourceLotNo ? ` (${p.sourceLotNo})` : ""}`, customer: p.customer, item: p.item, shade: p.shade,
      qty: Number(p.remaining), uom: p.uom, promisedDate: p.promisedDate!, risk, stands,
    }];
  });

  const planned = loads.filter(l => l.status === "Planned");
  const slim = (l: (typeof loads)[number]) => ({ id: l.id, batchNo: l.batchNo, machine: l.machine, customer: l.ownerName, qty: l.plannedQty, uom: l.loadUom, day: l.plannedStart });

  const capacity = machines.map(m => {
    const cells = machineCells(m, batches, stops, week, tz);
    const booked = cells.reduce((s, c) => s + c.bookedHours, 0);
    const available = m.hoursPerDay == null ? null : cells.reduce((s, c) => s + (c.availableHours ?? 0), 0);
    return {
      id: m.id, name: m.name, bookedHours: booked, availableHours: available,
      usedPct: available ? Math.round((booked / available) * 100) : null, overDays: cells.filter(c => c.over).map(c => c.day),
    };
  });

  const now = Date.now();
  const cycle = new Map(machines.map(m => [m.id, m.cycleHours]));
  const rerunOf = new Set(loads.filter(l => l.status !== "Cancelled").map(l => l.rerunOfNo).filter(Boolean));
  const claimed = new Set(claims.map(c => c.lotId));

  const customers = [...new Set(loads.filter(l => l.status === "Done" && l.ownerPartyId).map(l => l.ownerPartyId!))];
  const toDeliver = (await Promise.all(customers.map(async id => {
    const name = loads.find(l => l.ownerPartyId === id)?.ownerName ?? "";
    return (await deliverableFor(orgId, id)).filter(s => s.available > QTY_EPSILON)
      .map(s => ({ key: `${s.batchId}:${s.lotId}`, batchId: s.batchId, blocked: s.blocked, customer: name, batchNo: s.batchNo, lotNo: s.lotNo, theirLotNo: s.sourceLotNo, item: s.itemName, qty: s.available, uom: s.uom }));
  }))).flat();

  return {
    today,
    promises,
    rft: rft.overall,
    capacity,
    overdue: planned.filter(l => l.plannedStart && l.plannedStart < today).map(slim),
    unscheduled: planned.filter(l => !l.plannedStart).map(slim),
    noFormula: planned.filter(l => !l.formula).map(slim),
    runningLong: loads.filter(l => l.status === "Running" && !(l as { drainedAt?: Date | null }).drainedAt && l.startedAt && cycle.get(l.workCentreId) && now - l.startedAt.getTime() > cycle.get(l.workCentreId)! * 3_600_000)
      .map(l => ({ ...slim(l), hours: Math.round((now - l.startedAt!.getTime()) / 360_000) / 10, expected: cycle.get(l.workCentreId)! })),
    quality: loads.filter(l => l.status === "Done" && (l.quality === "Hold" || l.quality === "Failed") && !rerunOf.has(l.batchNo))
      .map(l => ({ ...slim(l), quality: l.quality })),
    overLoss: loss.filter(r => r.verdict === "abnormal" && !claimed.has(r.lotId))
      .map(r => ({ lotId: r.lotId, lotNo: r.lotNo, theirLotNo: r.sourceLotNo, customer: r.ownerName, item: r.itemName, lossPct: r.lossPct, tolerancePct: r.tolerancePct, over: r.abnormalQty, uom: r.uom })),
    shortages: short,
    expiring,
    toDeliver,
    toInvoice: deliveries.filter(d => d.status === "Posted" && d.billableLines > 0 && !d.invoiced)
      .map(d => ({ id: d.id, deliveryNo: d.deliveryNo, date: d.deliveryDate, partyId: d.partyId, customer: d.partyName, qty: d.outTotal })),
  };
}
