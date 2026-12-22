/**
 * Batch schedule, database half. Reading changes nothing; moving a batch changes only its planned day and
 * machine (a plan: no stock, no posting). Only a Planned batch can move.
 */

import { db } from "@/db";
import { and, asc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { parties, processBatches, productionDowntime, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { cardsByBatch } from "@/lib/dyeing/job-cards-server";
import { addDay, dayStart, machineCells, pushForward, type SchedBatch, type SchedMachine, type Stoppage } from "@/lib/dyeing/schedule";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const num = (v: unknown) => Number(v ?? 0);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDay(v, 0) === v;
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const tzOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) <= 840 ? n : 0; };

export type FullBatch = SchedBatch & { customer: string | null; formula: string | null; uom: string | null; shade: string | null; promisedDate: string | null };

export async function scheduleFacts(orgId: string, tz: number) {
  const [wcs, rows, down] = await Promise.all([
    db.select().from(workCentres).where(and(eq(workCentres.orgId, orgId), eq(workCentres.status, "Active"))).orderBy(asc(workCentres.name)),
    // Everything still open, plus finished batches (they took machine time on the day they ran).
    db.select({
      id: processBatches.id, batchNo: processBatches.batchNo, workCentreId: processBatches.workCentreId, status: processBatches.status,
      plannedStart: processBatches.plannedStart, startedAt: processBatches.startedAt, qty: processBatches.plannedQty,
      snapshot: processBatches.formulaSnapshot, customer: parties.name,
    }).from(processBatches).leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
      .where(and(eq(processBatches.orgId, orgId), or(inArray(processBatches.status, ["Planned", "Running"]), and(eq(processBatches.status, "Done"), isNotNull(processBatches.endedAt))))),
    db.select().from(productionDowntime).where(and(eq(productionDowntime.orgId, orgId), isNotNull(productionDowntime.workCentreId))),
  ]);
  const machines: (SchedMachine & { uom: string | null; maxLoad: number | null })[] = wcs
    // A work centre with no batch limit, no batch hours and no batches is not a dyeing machine (a manual station).
    .filter(w => w.maxLoad != null || w.cycleHours != null || rows.some(r => r.workCentreId === w.id))
    .map(w => ({
      id: w.id, name: w.name, hoursPerDay: w.hoursPerDay == null ? null : num(w.hoursPerDay), units: w.parallelUnits || 1,
      cycleHours: w.cycleHours == null ? null : num(w.cycleHours), uom: w.loadUom, maxLoad: w.maxLoad == null ? null : num(w.maxLoad),
    }));
  const uomBy = new Map(wcs.map(w => [w.id, w.loadUom]));
  const localDay = (d: Date) => new Date(d.getTime() - tz * 60_000).toISOString().slice(0, 10);
  const cards = await cardsByBatch(orgId, rows.filter(r => r.status !== "Done").map(r => r.id));
  const batches: FullBatch[] = rows.map(r => {
    const snap = r.snapshot as { code?: string; name?: string } | null;
    return {
      id: r.id, batchNo: r.batchNo, workCentreId: r.workCentreId, status: r.status, qty: num(r.qty),
      // A batch that has started sits on the day it actually started.
      day: r.startedAt ? localDay(r.startedAt) : r.plannedStart,
      customer: r.customer, formula: snap ? [snap.code, snap.name].filter(Boolean).join(" ") : null, uom: uomBy.get(r.workCentreId) ?? null,
      shade: cards.get(r.id)?.shade ?? null, promisedDate: cards.get(r.id)?.promisedDate ?? null,
    };
  });
  const now = Date.now();
  const stops: (Stoppage & { id: string; reason: string; notes: string | null; open: boolean })[] = down.map(d => ({
    id: d.id, workCentreId: d.workCentreId!, start: d.startedAt.getTime(), end: d.endedAt ? d.endedAt.getTime() : Math.max(now, d.startedAt.getTime()),
    reason: d.reason, notes: d.notes, open: !d.endedAt,
  }));
  return { machines, batches, stops };
}

export async function scheduleBoard(orgId: string, from: unknown, days: unknown, tzRaw: unknown) {
  if (!isDay(from)) return fail("Choose a start date.");
  const n = Math.min(31, Math.max(1, Math.round(num(days)) || 7));
  const tz = tzOf(tzRaw);
  const range = Array.from({ length: n }, (_, i) => addDay(from, i));
  const { machines, batches, stops } = await scheduleFacts(orgId, tz);
  const shown = new Set(range);
  const lo = dayStart(range[0], tz), hi = dayStart(addDay(range[n - 1], 1), tz);
  return {
    days: range,
    machines: machines.map(m => ({ ...m, cells: machineCells(m, batches, stops, range, tz) })),
    batches: batches.filter(b => (b.day && shown.has(b.day)) || b.status === "Running" || b.status === "Planned"),
    stoppages: stops.filter(s => s.end >= lo && s.start < hi).sort((a, b) => a.start - b.start),
  };
}

/** What would move if one machine's planned batches were pushed to where they fit. Writes nothing. */
export async function pushPreview(orgId: string, workCentreId: unknown, fromDay: unknown, tzRaw: unknown) {
  if (!isUuid(workCentreId)) return fail("That machine is not valid.");
  if (!isDay(fromDay)) return fail("Choose a start date.");
  const tz = tzOf(tzRaw);
  const { machines, batches, stops } = await scheduleFacts(orgId, tz);
  const m = machines.find(x => x.id === workCentreId);
  if (!m) return fail("That machine is not found.");
  if (m.hoursPerDay == null || !m.cycleHours) return fail(`Set ${m.name}'s working hours a day and hours per batch on Work Centres first.`);
  return pushForward(m, batches, stops, fromDay, tz);
}

/** Move planned batches to a day and, optionally, another machine. All are checked before any is written. */
export async function moveBatches(orgId: string, moves: unknown) {
  if (!Array.isArray(moves) || !moves.length) return fail("Nothing to move.");
  if (moves.length > 200) return fail("That is too many batches at once.");
  const list = moves as { id?: unknown; day?: unknown; workCentreId?: unknown }[];
  if (list.some(m => !isUuid(m.id) || (m.day !== null && !isDay(m.day)) || (m.workCentreId != null && !isUuid(m.workCentreId)))) return fail("One of the moves is not valid.");
  const ids = list.map(m => m.id as string);
  if (new Set(ids).size !== ids.length) return fail("A batch is listed twice.");
  const [batches, wcs] = await Promise.all([
    db.select().from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, ids))),
    db.select().from(workCentres).where(eq(workCentres.orgId, orgId)),
  ]);
  const by = new Map(batches.map(b => [b.id, b]));
  const wcBy = new Map(wcs.map(w => [w.id, w]));
  const writes = list.map(m => {
    const b = by.get(m.id as string);
    if (!b) return fail("Batch not found.");
    if (b.status !== "Planned") return fail(`${b.batchNo ?? "That batch"} is ${b.status.toLowerCase()} and can no longer be moved.`);
    const to = (m.workCentreId as string | null | undefined) ?? b.workCentreId;
    if (to !== b.workCentreId) {
      const target = wcBy.get(to), source = wcBy.get(b.workCentreId);
      if (!target || target.status !== "Active") return fail("That machine is not found.");
      if (target.loadUom && source?.loadUom && target.loadUom.toLowerCase() !== source.loadUom.toLowerCase()) return fail(`${target.name} is measured in ${target.loadUom}, not ${source.loadUom}.`);
      if (target.maxLoad != null && num(b.plannedQty) > num(target.maxLoad) + 1e-6) return fail(`${b.batchNo ?? "That batch"} is larger than ${target.name} takes.`);
    }
    return { id: b.id, day: m.day as string | null, workCentreId: to };
  });
  let moved = 0;
  for (const w of writes) {
    // Still planned at the moment of writing, so a batch started meanwhile stays where it is.
    const done = await db.update(processBatches).set({ plannedStart: w.day, workCentreId: w.workCentreId, updatedAt: new Date() })
      .where(and(eq(processBatches.id, w.id), eq(processBatches.orgId, orgId), eq(processBatches.status, "Planned"))).returning({ id: processBatches.id });
    moved += done.length;
  }
  return { moved, skipped: writes.length - moved };
}
