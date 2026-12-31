/** Where every job stands, database half (the rules are pure, in job-flow.ts). Reads only: nothing here moves stock or posts. */

import { db } from "@/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  customerDeliveries, customerDeliveryLines, dyeLotLines, dyeLots, loadChecks, parties, processBatches, reworkLines, shades,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { batchesOf, waitingLines } from "@/lib/dyeing/dye-lot-server";
import { invoicedLines } from "@/lib/dyeing/delivery-server";
import { isBillable } from "@/lib/dyeing/billable";
import { dyeSettings } from "@/lib/dyeing/preflight-server";
import { qualityStatus } from "@/lib/dyeing/loss";
import { REPORT_CHECK } from "@/lib/dyeing/testing";
import { requiresLabDip } from "@/lib/dyeing/preflight";
import { limitsFor, waitingForReport } from "@/lib/dyeing/testing-server";
import { KG_TOLERANCE, kg2 } from "@/lib/dyeing/dye-lot";
import { awaitedColours } from "@/lib/dyeing/orders-server";
import { listLoads } from "@/lib/dyeing/batches-server";
import { ordersOfLots } from "@/lib/dyeing/order-links";
import { byUrgency, jobFlow, type JobFlow } from "@/lib/dyeing/job-flow";

const num = (v: unknown) => Number(v ?? 0);

export type Job = {
  id: string; dyeLotNo: string; partyId: string; partyName: string; shadeId: string; shade: string; colourCode: string | null; depth: string | null; colour: string | null;
  processes: string[] | null; expectedDate: string | null; isSample: boolean; kg: number; rolls: number;
  machines: string[]; plannedStart: string | null; flow: JobFlow; toInvoice: { id: string; no: string | null }[];
  deliveredKg: number;
  /** The customer orders its goods came against. */
  orders: { id: string; no: string; customerRef: string | null }[];
  /** Dyeing cannot start until the customer approves the lab dip. */
  labDipPending: boolean;
  /** Goods of this lot came back and are not finished with yet. */
  reworking: boolean;
  /** Its batches, for the forecast of when it will be ready. */
  parts: { id: string; no: string | null; label: string; workCentreId: string; status: string; qty: number; left: number; drained: boolean; quality: string; reportMissing: boolean; hasFormula: boolean; rerun: boolean; fromReturn: boolean; plannedStart: string | null; startedAt: Date | null; endedAt: Date | null }[];
};

/** Kg handed back from each batch. */
async function sentLines(orgId: string, batchIds: string[]) {
  if (!batchIds.length) return [];
  const rows = await db.select({ batchId: customerDeliveryLines.batchId, qty: customerDeliveryLines.qtyOut })
    .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
    .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.batchId, batchIds), eq(customerDeliveries.status, "Posted")));
  return rows.map(r => ({ batchId: r.batchId, qty: num(r.qty) }));
}

/** Posted deliveries of these batches with work nobody has billed. */
async function unbilled(orgId: string, batchIds: string[]) {
  if (!batchIds.length) return [];
  const rows = await db.select({
    lineId: customerDeliveryLines.id, batchId: customerDeliveryLines.batchId, deliveryId: customerDeliveries.id, no: customerDeliveries.deliveryNo,
    reworkLineId: processBatches.reworkLineId, fault: reworkLines.fault, charge: reworkLines.charge,
  }).from(customerDeliveryLines)
    .innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
    .innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
    .leftJoin(reworkLines, and(eq(reworkLines.id, processBatches.reworkLineId), eq(reworkLines.orgId, orgId)))
    .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.batchId, batchIds), eq(customerDeliveries.status, "Posted")));
  const billed = await invoicedLines(orgId, [...new Set(rows.map(r => r.deliveryId))]);
  return rows.filter(r => isBillable(r) && !billed.has(r.lineId));
}

async function jobs(orgId: string, only: string[] | null, partyId?: string): Promise<Job[]> {
  const lots = await db.select({ d: dyeLots, partyName: parties.name, shade: shades.name, code: shades.pantoneCode, depth: shades.depth, colour: shades.colour }).from(dyeLots)
    .innerJoin(parties, eq(parties.id, dyeLots.partyId)).innerJoin(shades, eq(shades.id, dyeLots.shadeId))
    .where(and(eq(dyeLots.orgId, orgId), only ? inArray(dyeLots.id, only) : undefined, partyId ? eq(dyeLots.partyId, partyId) : undefined)).orderBy(desc(dyeLots.createdAt)).limit(1000);
  if (!lots.length) return [];
  const ids = lots.map(l => l.d.id);
  const [lines, { batches, waitingFor }, settings] = await Promise.all([
    db.select({ dyeLotId: dyeLotLines.dyeLotId, lotId: dyeLotLines.lotId, kg: dyeLotLines.kg, rolls: dyeLotLines.rolls }).from(dyeLotLines)
      .where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.dyeLotId, ids))),
    batchesOf(orgId, ids), dyeSettings(orgId),
  ]);
  const batchIds = batches.map(b => b.id);
  const orderOf = await ordersOfLots(orgId, [...new Set(lines.map(l => l.lotId))]);
  const [open, sent, checks] = await Promise.all([
    unbilled(orgId, batchIds), sentLines(orgId, batchIds),
    batchIds.length ? db.select({ batchId: loadChecks.batchId, name: loadChecks.name, result: loadChecks.result, checkedAt: loadChecks.checkedAt }).from(loadChecks)
      .where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, batchIds))) : [],
  ]);
  const partyIds = [...new Set(lots.map(l => l.d.partyId))];
  const reports = new Map(await Promise.all(partyIds.map(async p => {
    const theirs = batches.filter(b => b.ownerPartyId === p);
    const [{ required }, missing] = await Promise.all([limitsFor(orgId, p), waitingForReport(orgId, p, theirs, checks)]);
    return [p, { required, missing }] as const;
  })));

  return lots.map(({ d, partyName, shade, code, depth, colour }) => {
    const mine = batches.filter(b => b.dyeLotId === d.id);
    const own = lines.filter(l => l.dyeLotId === d.id);
    const kg = kg2(own.reduce((s, l) => s + num(l.kg), 0));
    const report = reports.get(d.partyId)!;
    let n = 0;
    const labels = new Map(mine.map(b => [b.id, b.fromReturn ? "the rework batch" : b.rerunOfId ? "the re-dye" : b.status === "Cancelled" ? "a cancelled batch" : `Batch ${++n}`]));
    const toInvoice = [...new Map(open.filter(o => mine.some(b => b.id === o.batchId)).map(o => [o.deliveryId, { id: o.deliveryId, no: o.no }])).values()];
    // The same sum as deliverableFor: what came out, less re-dyes that took it back to a machine, less what was handed over.
    const leftOf = (b: (typeof mine)[number]) => {
      const out = num(b.actualOutQty ?? b.plannedQty);
      const redyed = mine.filter(x => x.rerunOfId === b.id && !x.fromReturn && x.status !== "Cancelled").reduce((s, x) => s + num(x.plannedQty), 0);
      return kg2(out - redyed - sent.filter(x => x.batchId === b.id).reduce((s, x) => s + x.qty, 0));
    };
    const heldBy = (b: (typeof mine)[number]) => {
      if (b.quality !== "Hold" && b.quality !== "Failed") return null;
      const others = qualityStatus(checks.filter(c => c.batchId === b.id && c.name !== REPORT_CHECK));
      return others === "Hold" || others === "Failed" ? "check" as const : "report" as const;
    };
    const labDipPending = d.labDip === "pending" && !d.isSample && requiresLabDip(d.processes, settings.labDipProcesses);
    const live = mine.filter(b => b.status === "Planned" || b.status === "Running");
    return {
      id: d.id, labDipPending, dyeLotNo: d.dyeLotNo, partyId: d.partyId, partyName, shadeId: d.shadeId, shade, colourCode: code, depth, colour, processes: d.processes,
      expectedDate: d.expectedDate, isSample: d.isSample, kg, rolls: own.reduce((s, l) => s + (l.rolls ?? 0), 0),
      machines: [...new Set(live.map(b => b.machine))], plannedStart: live.map(b => b.plannedStart).filter(Boolean).sort()[0] ?? null, toInvoice,
      deliveredKg: kg2(sent.filter(x => mine.some(b => b.id === x.batchId)).reduce((s, x) => s + x.qty, 0)),
      orders: [...new Map(own.flatMap(l => orderOf.get(l.lotId) ?? []).map(o => [o.orderId, { id: o.orderId, no: o.orderNo, customerRef: o.customerRef }])).values()],
      reworking: waitingFor(d.id) > KG_TOLERANCE || mine.some(b => b.fromReturn && b.status !== "Cancelled" && leftOf(b) > KG_TOLERANCE),
      parts: mine.map(b => ({
        id: b.id, no: b.batchNo, label: labels.get(b.id)!, workCentreId: b.workCentreId, status: b.status, qty: num(b.plannedQty), left: leftOf(b), drained: !!b.drainedAt, quality: b.quality, reportMissing: report.missing.has(b.id),
        hasFormula: !!b.formulaId, rerun: !!b.rerunOfId, fromReturn: b.fromReturn, plannedStart: b.plannedStart, startedAt: b.startedAt, endedAt: b.endedAt,
      })),
      flow: jobFlow({
        kg, reworkWaiting: waitingFor(d.id), reportRequired: report.required, toInvoice,
        labDipPending,
        batches: mine.map(b => ({
          id: b.id, status: b.status, qty: num(b.plannedQty), rerunOfId: b.rerunOfId, fromReturn: b.fromReturn, quality: b.quality, drained: !!b.drainedAt,
          left: leftOf(b), heldBy: heldBy(b), label: labels.get(b.id)!, hasFormula: !!b.formulaId, plannedStart: b.plannedStart, reportMissing: report.missing.has(b.id),
        })),
      }),
    };
  });
}

/** Everything the Job Board shows: fabric still to come, goods waiting for a dye lot, every open job, and how many are closed. */
export async function jobBoard(orgId: string, withClosed: boolean, preloaded?: Awaited<ReturnType<typeof listLoads>>) {
  const [all, waiting, ordered, loads] = await Promise.all([jobs(orgId, null), waitingLines(orgId), awaitedColours(orgId), preloaded ?? listLoads(orgId)]);
  // Batches planned straight from stock have no dye lot, so no card here: they are counted, never forgotten.
  const loose = loads.filter(l => !l.dyeLotId && (l.status === "Planned" || l.status === "Running")).map(l => ({ id: l.id, batchNo: l.batchNo, promisedDate: l.promisedDate, plannedStart: l.plannedStart }));
  const open = all.filter(j => j.flow.stage !== "closed");
  return { jobs: byUrgency(withClosed ? all : open), closed: all.length - open.length, waiting, ordered, loose };
}

export const customerJobs = (orgId: string, partyId: string) => jobs(orgId, null, partyId);

/** The stage each of these dye lots is at, for the order they came from. */
export async function stagesOf(orgId: string, dyeLotIds: string[]) {
  return dyeLotIds.length ? (await jobs(orgId, dyeLotIds)).map(j => ({ id: j.id, stage: j.flow.stage, stops: j.flow.stops, kg: j.kg, deliveredKg: j.deliveredKg })) : [];
}

export async function jobFlowOf(orgId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new LedgerValidationError("Dye lot not found.");
  const [job] = await jobs(orgId, [id]);
  if (!job) throw new LedgerValidationError("Dye lot not found.");
  return { flow: job.flow, toInvoice: job.toInvoice, orders: job.orders };
}
