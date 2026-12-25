/**
 * Process tracking and loss: the db half of lib/dyeing/loss.ts. Finishing a load with its actual quantities, checks and the
 * quality status derived from them, re-running a finished load, per-lot loss against a tolerance, and the stoppages that
 * overlapped a load. Every query is scoped to the organisation. neon-http has no transactions, so each write validates first
 * and a multi-row create removes what it made if a later step fails.
 */

import { REPORT_CHECK } from "@/lib/dyeing/testing";
import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { apItems, customerDeliveries, customerDeliveryLines, inventoryLots, loadChecks, lossTolerances, parties, processBatchLots, processBatches, productionDowntime, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { roundQty } from "@/lib/inventory/round";
import {
  RERUN_REASONS, apportion, completionError, isCheckResult, isDeliverable, isRerunReason, leftToRerun, lossVerdict, lotLoss, overTaken, overlapMinutes, qualityStatus,
  rerunQtyError, toleranceError, toleranceFor, type FinishedShare, type QualityStatus,
} from "@/lib/dyeing/loss";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const str = (v: unknown, n: number) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
};

/* ───────────────────────────── tolerances ───────────────────────────── */

export async function listTolerances(orgId: string) {
  const rows = await db.select({ id: lossTolerances.id, partyId: lossTolerances.partyId, partyName: parties.name, pct: lossTolerances.tolerancePct })
    .from(lossTolerances).leftJoin(parties, eq(parties.id, lossTolerances.partyId)).where(eq(lossTolerances.orgId, orgId));
  return rows.map(r => ({ ...r, pct: num(r.pct) })).sort((a, b) => (a.partyId ? 1 : 0) - (b.partyId ? 1 : 0) || String(a.partyName ?? "").localeCompare(String(b.partyName ?? "")));
}

/** Set (or, with a null percentage, remove) the tolerance of one customer; a null customer is the organisation default. */
export async function setTolerance(orgId: string, partyId: string | null, pct: number | null) {
  if (partyId != null) {
    if (!isUuid(partyId)) fail("That customer is not valid.");
    const [p] = await db.select({ id: parties.id }).from(parties).where(and(eq(parties.orgId, orgId), eq(parties.id, partyId))).limit(1);
    if (!p) fail("That customer was not found.");
  }
  const scope = partyId == null ? sql`${lossTolerances.partyId} is null` : eq(lossTolerances.partyId, partyId);
  if (pct == null) { await db.delete(lossTolerances).where(and(eq(lossTolerances.orgId, orgId), scope)); return { partyId, pct: null }; }
  const bad = toleranceError(pct);
  if (bad) fail(bad);
  const value = String(Math.round(pct * 1e4) / 1e4);
  const upd = await db.update(lossTolerances).set({ tolerancePct: value, updatedAt: new Date() }).where(and(eq(lossTolerances.orgId, orgId), scope)).returning({ id: lossTolerances.id });
  if (!upd.length) {
    try { await db.insert(lossTolerances).values({ orgId, partyId, tolerancePct: value }); }
    catch { await db.update(lossTolerances).set({ tolerancePct: value, updatedAt: new Date() }).where(and(eq(lossTolerances.orgId, orgId), scope)); }
  }
  return { partyId, pct };
}

const rulesOf = async (orgId: string) => (await listTolerances(orgId)).map(r => ({ partyId: r.partyId, pct: r.pct }));

/* ───────────────────────────── loss per lot ───────────────────────────── */

/** First-pass work, or the rework of returned goods (0175): their weight and loss are never added together. */
export type Stream = "first" | "rework";
const inStream = (stream: Stream) => (stream === "rework" ? sql`${processBatches.reworkLineId} is not null` : sql`${processBatches.reworkLineId} is null`);

/** Every share of a finished load that touched any of these lots (each load apportioned over ALL its own sources first). */
async function sharesFor(orgId: string, lotIds: string[], stream: Stream): Promise<FinishedShare[]> {
  if (!lotIds.length) return [];
  const touching = await db.selectDistinct({ batchId: processBatchLots.batchId }).from(processBatchLots)
    .innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, lotIds), eq(processBatches.status, "Done"), sql`${processBatches.actualOutQty} is not null`, inStream(stream)));
  const ids = touching.map(t => t.batchId);
  if (!ids.length) return [];
  const [batches, sources] = await Promise.all([
    db.select({ id: processBatches.id, rerunOfId: processBatches.rerunOfId, fromReturn: processBatches.fromReturn, inQty: processBatches.actualInQty, outQty: processBatches.actualOutQty })
      .from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, ids))),
    db.select({ batchId: processBatchLots.batchId, lotId: processBatchLots.lotId, qty: processBatchLots.qty, outQty: processBatchLots.outQty })
      .from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, ids))),
  ]);
  const out: FinishedShare[] = [];
  for (const b of batches) {
    const parts = apportion(num(b.inQty), num(b.outQty), sources.filter(s => s.batchId === b.id).map(s => ({ lotId: s.lotId, qty: num(s.qty), outQty: s.outQty == null ? null : num(s.outQty) })));
    for (const p of parts) out.push({ batchId: b.id, rerun: !!b.rerunOfId && !b.fromReturn, lotId: p.lotId, inQty: p.inQty, outQty: p.outQty });
  }
  return out;
}

export type LotLossRow = {
  lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; uom: string | null; ownerPartyId: string | null; ownerName: string | null;
  loadedQty: number; lossQty: number; finalQty: number; lossPct: number | null; loads: number;
  tolerancePct: number | null; verdict: "none" | "gain" | "report" | "within" | "abnormal"; abnormalQty: number;
};

/** Loss per source lot (loaded, lost, final, tolerance verdict) for specific lots. */
export async function lossRowsFor(orgId: string, lotIds: string[], stream: Stream = "first"): Promise<LotLossRow[]> {
  const losses = lotLoss((await sharesFor(orgId, lotIds, stream)).filter(s => lotIds.includes(s.lotId)));
  if (!losses.length) return [];
  const [lots, rules] = await Promise.all([
    db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, ownerPartyId: inventoryLots.ownerPartyId, itemName: apItems.name, uom: apItems.baseUom, ownerName: parties.name })
      .from(inventoryLots).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId)).leftJoin(parties, eq(parties.id, inventoryLots.ownerPartyId))
      .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, losses.map(l => l.lotId)))),
    rulesOf(orgId),
  ]);
  const by = new Map(lots.map(l => [l.id, l]));
  return losses.flatMap(l => {
    const lot = by.get(l.lotId);
    if (!lot) return [];
    const tol = toleranceFor(lot.ownerPartyId ?? null, rules);
    const v = lossVerdict(l.lossPct, tol, l.loadedQty);
    return [{
      lotId: l.lotId, lotNo: lot.lotNo, sourceLotNo: lot.sourceLotNo, itemName: lot.itemName, uom: lot.uom, ownerPartyId: lot.ownerPartyId ?? null, ownerName: lot.ownerName ?? null,
      loadedQty: l.loadedQty, lossQty: l.lossQty, finalQty: l.finalQty, lossPct: l.lossPct, loads: l.loads, tolerancePct: tol, verdict: v.kind, abnormalQty: v.abnormalQty,
    }];
  });
}

/** Loss by source lot over every finished load, optionally for one customer. */
export async function lossReport(orgId: string, f: { partyId?: string | null } = {}) {
  if (f.partyId && !isUuid(f.partyId)) fail("That customer is not valid.");
  const rows = await db.selectDistinct({ lotId: processBatchLots.lotId }).from(processBatchLots)
    .innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId)).innerJoin(inventoryLots, eq(inventoryLots.id, processBatchLots.lotId))
    .where(and(eq(processBatchLots.orgId, orgId), eq(processBatches.status, "Done"), sql`${processBatches.actualOutQty} is not null`,
      f.partyId ? eq(inventoryLots.ownerPartyId, f.partyId) : undefined));
  const ids = rows.map(r => r.lotId);
  const out = await lossRowsFor(orgId, ids);
  return out.sort((a, b) => (b.lossPct ?? -1e9) - (a.lossPct ?? -1e9));
}

/* ───────────────────────────── finishing a load ───────────────────────────── */

/**
 * Finish a RUNNING load with what actually went in and came out. A loss above the tolerance is reported in the answer, never
 * refused: the goods already went through the machine.
 */
export async function completeLoad(orgId: string, id: string, input: { inQty?: unknown; outQty?: unknown; operator?: unknown; note?: unknown }) {
  if (!isUuid(id)) fail("Batch not found.");
  const inQty = roundQty(Number(input.inQty)), outQty = roundQty(Number(input.outQty));
  const err = completionError({ inQty, outQty });
  if (err) fail(err);
  const [b] = await db.select({ id: processBatches.id, status: processBatches.status, reworkLineId: processBatches.reworkLineId }).from(processBatches).where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  if (b!.status !== "Running") fail(b!.status === "Planned" ? "Start the batch before finishing it." : `A ${b!.status.toLowerCase()} batch cannot be finished.`);
  // Claim the finish in the statement itself, so two clicks cannot both record it.
  const done = await db.update(processBatches).set({
    status: "Done", endedAt: new Date(), updatedAt: new Date(), actualInQty: inQty.toFixed(6), actualOutQty: outQty.toFixed(6),
    operator: str(input.operator, 128), completionNote: str(input.note, 255),
  }).where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId), eq(processBatches.status, "Running"))).returning({ id: processBatches.id });
  if (!done.length) fail("That batch was changed by someone else. Reload it.");
  const lossQty = roundQty(inQty - outQty);
  const lotIds = (await db.select({ lotId: processBatchLots.lotId }).from(processBatchLots).where(and(eq(processBatchLots.batchId, id), eq(processBatchLots.orgId, orgId)))).map(r => r.lotId);
  const lots = await lossRowsFor(orgId, lotIds, b!.reworkLineId ? "rework" : "first");
  return {
    id, status: "Done", inQty, outQty, lossQty, lossPct: inQty > 0 ? Math.round((lossQty / inQty) * 1e6) / 1e4 : null,
    lots, abnormal: lots.filter(l => l.verdict === "abnormal"),
  };
}

/* ───────────────────────────── checks and quality ───────────────────────────── */

export async function addCheck(orgId: string, batchId: string, input: { name?: unknown; result?: unknown; value?: unknown; note?: unknown }, actorId: string | null) {
  if (!isUuid(batchId)) fail("Batch not found.");
  const name = str(input.name, 64);
  if (!name) fail("Name the check.");
  if (isReportCheck(name!)) fail("A testing report is recorded on the dye lot, not as a batch check.");
  if (!isCheckResult(input.result)) fail("Choose Pass, Fail or Hold.");
  const [b] = await db.select({ status: processBatches.status }).from(processBatches).where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  if (b!.status === "Cancelled") fail("A cancelled batch takes no checks.");
  const [row] = await db.insert(loadChecks).values({ orgId, batchId, name: name!, result: input.result as string, value: str(input.value, 64), note: str(input.note, 255), checkedBy: actorId }).returning();
  return row;
}

export async function deleteCheck(orgId: string, checkId: string) {
  if (!isUuid(checkId)) fail("Check not found.");
  const [row] = await db.select({ name: loadChecks.name }).from(loadChecks).where(and(eq(loadChecks.id, checkId), eq(loadChecks.orgId, orgId))).limit(1);
  if (row && isReportCheck(row.name)) fail("This is a testing report's verdict. Record a re-test on the dye lot instead.");
  const gone = await db.delete(loadChecks).where(and(eq(loadChecks.id, checkId), eq(loadChecks.orgId, orgId))).returning({ id: loadChecks.id });
  if (!gone.length) fail("Check not found.");
  return { id: checkId };
}

const isReportCheck = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase() === REPORT_CHECK.toLowerCase();

/* ───────────────────────────── re-run ───────────────────────────── */

/** What came out of a finished load per source lot, and what live re-runs and deliveries have taken from it. */
async function takenFrom(orgId: string, b: { id: string; actualInQty: unknown; actualOutQty: unknown }) {
  const [srcs, reruns, sent] = await Promise.all([
    db.select({ lotId: processBatchLots.lotId, qty: processBatchLots.qty, outQty: processBatchLots.outQty }).from(processBatchLots)
      .where(and(eq(processBatchLots.batchId, b.id), eq(processBatchLots.orgId, orgId))),
    db.select({ lotId: processBatchLots.lotId, qty: processBatchLots.qty }).from(processBatches).innerJoin(processBatchLots, eq(processBatchLots.batchId, processBatches.id))
      .where(and(eq(processBatches.orgId, orgId), eq(processBatches.rerunOfId, b.id), eq(processBatches.fromReturn, false), inArray(processBatches.status, ["Planned", "Running", "Done"]))),
    db.select({ lotId: customerDeliveryLines.lotId, qty: customerDeliveryLines.qtyOut }).from(customerDeliveryLines)
      .innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), eq(customerDeliveryLines.batchId, b.id), eq(customerDeliveries.status, "Posted"))),
  ]);
  const shares = apportion(num(b.actualInQty), num(b.actualOutQty), srcs.map(s => ({ lotId: s.lotId, qty: num(s.qty), outQty: s.outQty == null ? null : num(s.outQty) })));
  return { shares, gone: [...reruns, ...sent].map(g => ({ lotId: g.lotId, qty: num(g.qty) })) };
}
const rerunnable = async (orgId: string, b: Parameters<typeof takenFrom>[1]) => { const t = await takenFrom(orgId, b); return leftToRerun(t.shares, t.gone); };

/**
 * A new planned load that runs (part of) what came out of a FINISHED load again, linked to it with a reason. It draws from the
 * same source lots, in proportion to what is still here of each. It does not hold the lots again: the original load already holds them (see
 * allocatedByLot), so a re-run can never be refused for quantity the goods already account for.
 */
export async function createRerun(orgId: string, input: { fromId?: unknown; reason?: unknown; qty?: unknown; workCentreId?: unknown; plannedStart?: unknown; note?: unknown }, actorId: string | null) {
  if (!isUuid(input.fromId)) fail("Batch not found.");
  if (!isRerunReason(input.reason)) fail("Choose why it is being run again.");
  const [o] = await db.select().from(processBatches).where(and(eq(processBatches.id, input.fromId as string), eq(processBatches.orgId, orgId))).limit(1);
  if (!o) return fail("Batch not found.");
  if (o!.status !== "Done" || o!.actualOutQty == null) fail("Only a finished batch can be run again.");
  const out = num(o!.actualOutQty);
  const left = await rerunnable(orgId, o!);
  const already = roundQty(out - left.reduce((s, l) => s + l.qty, 0));
  const qty = input.qty == null || input.qty === "" ? roundQty(out - already) : roundQty(Number(input.qty));
  const qErr = rerunQtyError(qty, out, already);
  if (qErr) fail(qErr);
  const wcId = input.workCentreId ? String(input.workCentreId) : o!.workCentreId;
  if (!isUuid(wcId)) fail("Choose a machine.");
  const [wc] = await db.select().from(workCentres).where(and(eq(workCentres.id, wcId), eq(workCentres.orgId, orgId))).limit(1);
  if (!wc) return fail("That machine was not found.");
  if (wc!.status !== "Active") fail(`${wc!.name} is inactive.`);
  if (wc!.maxLoad != null && qty > num(wc!.maxLoad) + 1e-9) fail(`${wc!.name} takes at most ${num(wc!.maxLoad)} at once; run it in several re-runs.`);
  if (input.plannedStart && !isDay(input.plannedStart)) fail("The planned date must be a real day (YYYY-MM-DD).");

  const shares = apportion(qty, 0, left).filter(s => s.inQty > 0);
  if (!shares.length) fail("That batch has no source lots to run again.");

  const batchNo = await nextDocNumber(orgId, "ProcessBatch");
  const now = new Date();
  const [nb] = await db.insert(processBatches).values({
    orgId, batchNo, workCentreId: wcId, moId: o!.moId, seq: 1, plannedQty: qty.toFixed(6), status: "Planned", plannedStart: (input.plannedStart as string) || null,
    ownerPartyId: o!.ownerPartyId, note: str(input.note, 255), rerunOfId: o!.id, rerunReason: input.reason as string, reworkLineId: o!.reworkLineId, dyeLotId: o!.dyeLotId, liquorRatio: o!.liquorRatio, createdBy: actorId, createdAt: now, updatedAt: now,
  } as any).returning({ id: processBatches.id, batchNo: processBatches.batchNo });
  try {
    await db.insert(processBatchLots).values(shares.map(s => ({ orgId, batchId: nb.id, lotId: s.lotId, qty: s.inQty.toFixed(6) })) as any);
  } catch (e) {
    await db.delete(processBatches).where(eq(processBatches.id, nb.id)).catch(c => console.error("[batches] COULD NOT remove the re-run after a failed plan:", nb.id, c));
    throw e;
  }
  // Someone may have delivered these goods, or planned the same re-run, since they were counted above.
  const after = await takenFrom(orgId, o!);
  if (overTaken(after.shares.filter(s => shares.some(x => x.lotId === s.lotId)), after.gone)) {
    await db.delete(processBatches).where(eq(processBatches.id, nb.id));
    fail("Someone else just delivered or re-ran these goods. Reload and try again; nothing was planned.");
  }
  return { id: nb.id, batchNo: nb.batchNo, qty, reason: RERUN_REASONS[input.reason as keyof typeof RERUN_REASONS] };
}

/* ───────────────────────────── the loads list and one load ───────────────────────────── */

export type LoadExtras = {
  quality: QualityStatus; checkCount: number; inQty: number | null; outQty: number | null; lossPct: number | null;
  downtimeMinutes: number; rerunOfNo: string | null; rerunReason: string | null; operator: string | null; deliverable: boolean; rework: boolean;
};

/** Quality, actuals, stoppage time and re-run link for a page of loads, in a handful of queries for the whole page. */
export async function loadExtras(orgId: string, rows: { id: string; status: string; workCentreId: string; startedAt: Date | null; endedAt: Date | null }[]): Promise<Map<string, LoadExtras>> {
  const out = new Map<string, LoadExtras>();
  if (!rows.length) return out;
  const ids = rows.map(r => r.id);
  const [facts, checks] = await Promise.all([
    db.select({ id: processBatches.id, inQty: processBatches.actualInQty, outQty: processBatches.actualOutQty, operator: processBatches.operator, rerunOfId: processBatches.rerunOfId, rerunReason: processBatches.rerunReason, reworkLineId: processBatches.reworkLineId })
      .from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, ids))),
    db.select({ batchId: loadChecks.batchId, name: loadChecks.name, result: loadChecks.result, checkedAt: loadChecks.checkedAt })
      .from(loadChecks).where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, ids))).orderBy(asc(loadChecks.checkedAt)),
  ]);
  const factBy = new Map(facts.map(f => [f.id, f]));
  const rerunIds = [...new Set(facts.map(f => f.rerunOfId).filter((x): x is string => !!x))];
  const origNos = rerunIds.length ? await db.select({ id: processBatches.id, no: processBatches.batchNo }).from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, rerunIds))) : [];
  const noBy = new Map(origNos.map(o => [o.id, o.no]));

  const now = new Date();
  const started = rows.filter(r => r.startedAt);
  const wcIds = [...new Set(started.map(r => r.workCentreId))];
  const stops = wcIds.length ? await db.select({ wc: productionDowntime.workCentreId, start: productionDowntime.startedAt, end: productionDowntime.endedAt })
    .from(productionDowntime).where(and(eq(productionDowntime.orgId, orgId), inArray(productionDowntime.workCentreId, wcIds))) : [];

  for (const r of rows) {
    const f = factBy.get(r.id);
    const cs = checks.filter(c => c.batchId === r.id);
    const quality = qualityStatus(cs);
    const inQty = f?.inQty == null ? null : num(f.inQty), outQty = f?.outQty == null ? null : num(f.outQty);
    const lossPct = inQty && outQty != null ? Math.round(((inQty - outQty) / inQty) * 1e6) / 1e4 : null;
    const minutes = r.startedAt ? stops.filter(s => s.wc === r.workCentreId).reduce((m, s) => m + overlapMinutes(r.startedAt!, r.endedAt ?? now, s.start, s.end), 0) : 0;
    out.set(r.id, {
      quality, checkCount: cs.length, inQty, outQty, lossPct, downtimeMinutes: minutes,
      rerunOfNo: f?.rerunOfId ? noBy.get(f.rerunOfId) ?? null : null, rerunReason: f?.rerunReason ?? null, operator: f?.operator ?? null, deliverable: isDeliverable(r.status, quality), rework: !!f?.reworkLineId,
    });
  }
  return out;
}

/** One load in full: its figures, checks and derived quality, how its loss splits over its lots, and its re-runs. */
export async function loadDetail(orgId: string, id: string) {
  if (!isUuid(id)) fail("Batch not found.");
  const [b] = await db.select({ b: processBatches, machine: workCentres.name, loadUom: workCentres.loadUom, ownerName: parties.name })
    .from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId)).leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
    .where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  const [sources, checks, reruns] = await Promise.all([
    db.select({ lotId: processBatchLots.lotId, qty: processBatchLots.qty, outQty: processBatchLots.outQty, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name })
      .from(processBatchLots).innerJoin(inventoryLots, eq(inventoryLots.id, processBatchLots.lotId)).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
      .where(and(eq(processBatchLots.batchId, id), eq(processBatchLots.orgId, orgId))),
    db.select().from(loadChecks).where(and(eq(loadChecks.batchId, id), eq(loadChecks.orgId, orgId))).orderBy(asc(loadChecks.checkedAt)),
    db.select({ id: processBatches.id, batchNo: processBatches.batchNo, status: processBatches.status, qty: processBatches.plannedQty, reason: processBatches.rerunReason, fromReturn: processBatches.fromReturn })
      .from(processBatches).where(and(eq(processBatches.orgId, orgId), eq(processBatches.rerunOfId, id))).orderBy(desc(processBatches.createdAt)),
  ]);
  const quality = qualityStatus(checks);
  const inQty = b!.b.actualInQty == null ? null : num(b!.b.actualInQty), outQty = b!.b.actualOutQty == null ? null : num(b!.b.actualOutQty);
  const thisLoad = inQty != null && outQty != null ? apportion(inQty, outQty, sources.map(s => ({ lotId: s.lotId, qty: num(s.qty), outQty: (s as { outQty?: unknown }).outQty == null ? null : num((s as { outQty?: unknown }).outQty) }))) : [];
  const lotRows = await lossRowsFor(orgId, sources.map(s => s.lotId), b!.b.reworkLineId ? "rework" : "first");
  const [orig] = b!.b.rerunOfId ? await db.select({ no: processBatches.batchNo }).from(processBatches).where(eq(processBatches.id, b!.b.rerunOfId)).limit(1) : [];
  const rerunLeft = b!.b.status === "Done" && outQty != null ? roundQty((await rerunnable(orgId, b!.b)).reduce((s, l) => s + l.qty, 0)) : 0;
  return {
    id: b!.b.id, batchNo: b!.b.batchNo, status: b!.b.status, machine: b!.machine, loadUom: b!.loadUom, ownerName: b!.ownerName,
    plannedQty: num(b!.b.plannedQty), inQty, outQty, startedAt: b!.b.startedAt, endedAt: b!.b.endedAt, operator: b!.b.operator, completionNote: b!.b.completionNote,
    rerunOfNo: orig?.no ?? null, rerunReason: b!.b.rerunReason ? RERUN_REASONS[b!.b.rerunReason as keyof typeof RERUN_REASONS] ?? b!.b.rerunReason : null,
    quality, deliverable: isDeliverable(b!.b.status, quality), rework: !!b!.b.reworkLineId,
    sources: sources.map(s => ({ ...s, qty: num(s.qty), thisIn: thisLoad.find(t => t.lotId === s.lotId)?.inQty ?? null, thisOut: thisLoad.find(t => t.lotId === s.lotId)?.outQty ?? null })),
    checks, lots: lotRows, reruns: reruns.map(r => ({ ...r, qty: num(r.qty) })),
    canRerun: rerunLeft > 0, rerunLeft,
  };
}
