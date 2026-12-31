/**
 * Machine loads — the database half (rules are pure, in split.ts).
 *
 * A load PLANS a quantity on a work centre, taken from one or more lots. It moves no stock and posts nothing:
 * the lots' balances are untouched. What it does is HOLD the quantity: a lot's free quantity for another load
 * (or a re-lot) is remaining - allocated to orders - planned in other loads. neon-http has no transactions, so
 * everything is validated before the first write, the write is two multi-row inserts, and after them the
 * lots' headroom is re-checked: a concurrent plan that over-booked a lot is undone rather than left standing.
 */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { apItems, customerDeliveries, customerDeliveryLines, dyeLots, inventoryLots, parties, processBatches, processBatchLots, shades, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { assertNotInDyeLot } from "@/lib/dyeing/dye-lot-links";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { loadExtras } from "@/lib/dyeing/tracking-server";
import { allWeighed } from "@/lib/dyeing/batch-list";
import { cardsByBatch } from "@/lib/dyeing/job-cards-server";
import { claimRolls, freeRollsOf, rollCountByBatch } from "@/lib/dyeing/rolls-server";
import { ROLL_TOLERANCE, drawsFromRolls, packRolls } from "@/lib/dyeing/rolls";
import { QTY_EPSILON, roundQty } from "@/lib/inventory/round";
import { assignSources, checkLoads, loadFactor, machineIsFull, planByMode, type LoadLimits, type PlanMode } from "@/lib/dyeing/split";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
// A load holds its quantity until it is cancelled. A DONE load keeps holding: the lot's balance is not reduced
// by planning, so releasing the hold on completion would let the same quantity be planned and processed twice.
const ACTIVE = ["Planned", "Running", "Done"];
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
/** A real calendar day, read from its parts (never through Date, which would shift it by timezone). */
function isDay(v: unknown): boolean {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
}
const idList = (v: unknown): string[] => {
  if (!Array.isArray(v)) return fail("Choose at least one lot.");
  const ids = [...new Set(v.map(x => String(x)))];
  if (ids.length > 200) fail("That is too many lots at once.");
  if (ids.some(x => !isUuid(x))) fail("One of the lots is not valid.");
  return ids;
};

export const limitsOf = (wc: { maxLoad: unknown; minLoad: unknown }): LoadLimits => ({
  max: wc.maxLoad == null ? null : num(wc.maxLoad),
  min: wc.minLoad == null ? null : num(wc.minLoad),
});

/** Quantity of each lot held by loads that are still planned or running. */
export async function plannedByLot(orgId: string, lotIds: string[], exceptBatchIds: string[] = []): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!lotIds.length) return out;
  const rows = await db.select({ lotId: processBatchLots.lotId, qty: sql<string>`sum(${processBatchLots.qty})`, batchId: processBatchLots.batchId })
    .from(processBatchLots).innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, lotIds), inArray(processBatches.status, ACTIVE), sql`(${processBatches.rerunOfId} is null or ${processBatches.fromReturn})`))
    .groupBy(processBatchLots.lotId, processBatchLots.batchId);
  for (const r of rows) if (!exceptBatchIds.includes(r.batchId)) out.set(r.lotId, roundQty((out.get(r.lotId) ?? 0) + num(r.qty)));
  return out;
}

async function lotsWithFree(orgId: string, lotIds: string[]) {
  const lots = lotIds.length ? await db.select().from(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, lotIds))) : [];
  // allocatedByLot already includes quantity planned in loads, so it is the whole "held" figure.
  const held = await allocatedByLot(orgId, lots.map(l => l.id), null);
  return lots.map(l => ({ ...l, free: roundQty(num(l.remainingQty) - (held.get(l.id) ?? 0)) }));
}

const byAge = <T extends { receivedDate: unknown; createdAt: unknown }>(a: T, b: T) =>
  String(a.receivedDate ?? "").localeCompare(String(b.receivedDate ?? "")) || String(a.createdAt).localeCompare(String(b.createdAt));

/** What would a split look like? Read-only: the suggestion for these lots on one machine. */
export async function suggestLoads(orgId: string, input: { lotIds?: string[]; workCentreId?: string | null; mode?: string | null }) {
  const mode: PlanMode = input.mode === "fill" || input.mode === "apart" ? input.mode : "even";
  const ids = idList(input.lotIds);
  if (!ids.length) fail("Choose at least one lot.");
  if (input.workCentreId && !isUuid(input.workCentreId)) fail("That machine is not valid.");
  const lots = (await lotsWithFree(orgId, ids)).filter(l => l.status === "Open").sort(byAge);
  if (lots.length !== ids.length) fail("One of the lots was not found or is already empty.");
  const total = roundQty(lots.reduce((s, l) => s + Math.max(l.free, 0), 0));
  let machine: { id: string; name: string; limits: LoadLimits; uom: string | null } | null = null;
  if (input.workCentreId) {
    const [wc] = await db.select().from(workCentres).where(and(eq(workCentres.id, String(input.workCentreId)), eq(workCentres.orgId, orgId))).limit(1);
    if (!wc) fail("That machine was not found.");
    machine = { id: wc!.id, name: wc!.name, limits: limitsOf(wc!), uom: wc!.loadUom };
  }
  const lotRows = lots.map(l => ({ id: l.id, lotNo: l.lotNo, sourceLotNo: l.sourceLotNo, free: l.free, remaining: num(l.remainingQty) }));
  const slices = lots.map(l => ({ lotId: l.id, free: Math.max(l.free, 0) }));
  const rolls = await freeRollsOf(orgId, ids);
  if (rolls.length) {
    // Listed roll by roll: batches are groups of whole rolls, never a fraction of one.
    const limits = machine?.limits ?? { max: null, min: null };
    const unlisted = lots.find(l => l.free > ROLL_TOLERANCE && !rolls.some(r => r.lotId === l.id));
    if (unlisted) fail(`Lot ${unlisted.lotNo ?? ""} has no roll list. List its rolls, or plan it on its own.`);
    const groups = mode === "apart" ? ids.map(id => rolls.filter(r => r.lotId === id)) : [rolls];
    const packed = groups.filter(g => g.length).map(g => packRolls(g, limits, mode === "fill" ? "full" : "even"));
    const loads = packed.flatMap(p => p.loads);
    const got = drawsFromRolls(loads.map(l => l.rollIds), rolls, new Map(slices.map(s => [s.lotId, s.free])));
    if (got.error) fail(got.error);
    const byId = new Map(rolls.map(r => [r.id, r]));
    return {
      total, machine, mode, byRolls: true, loads: loads.map(l => l.qty), loadLots: loads.map(() => null),
      rollLoads: loads.map(l => ({ rollIds: l.rollIds, weights: l.rollIds.map(id => byId.get(id)!.weight) })),
      warnings: [...new Set(packed.flatMap(p => p.warnings))], sources: got.draws ?? [], lots: lotRows,
    };
  }
  const plan = planByMode(mode, slices, machine?.limits ?? { max: null, min: null });
  const filled = assignSources(plan.loads, slices);
  return {
    total, machine, mode, loads: plan.loads.map(l => l.qty), loadLots: plan.loads.map(l => l.lotId), warnings: plan.warnings,
    sources: filled ?? [], lots: lotRows,
  };
}

export interface CreateLoadsInput {
  lotIds?: string[];
  moId?: string | null;
  /** `lotId` (optional) makes a load draw only from that lot; otherwise lots are used oldest first. */
  /** `rollIds` is required when the lots are listed roll by roll; the quantity is then the rolls' weight. */
  loads?: { workCentreId?: string; qty?: number; plannedStart?: string | null; note?: string | null; lotId?: string | null; rollIds?: string[] }[];
}

/**
 * Plan loads for lots. Lots are consumed oldest first, a load taking pieces of several lots when it needs to.
 * All lots must be held by the same party (or all be ours): a load never mixes owners.
 */
export async function createLoads(orgId: string, input: CreateLoadsInput, actorId: string | null) {
  const ids = idList(input.lotIds);
  if (!ids.length) fail("Choose at least one lot.");
  if (!Array.isArray(input.loads) || !input.loads.length) fail("Add at least one batch.");
  const reqs = input.loads!;
  if (reqs.length > 200) fail("That is too many batches at once.");
  reqs.forEach((r, i) => {
    if (!r || typeof r !== "object") fail(`Batch ${i + 1} is not valid.`);
    if (!isUuid(r.workCentreId)) fail(`Batch ${i + 1}: choose a machine.`);
    if (!Number.isFinite(Number(r.qty)) || Number(r.qty) > 1e12) fail(`Batch ${i + 1}: enter a quantity.`);
    if (r.lotId != null && r.lotId !== "" && (!isUuid(r.lotId) || !ids.includes(r.lotId))) fail(`Batch ${i + 1}: that lot is not one of the lots being planned.`);
  });
  if (input.moId && !isUuid(input.moId)) fail("That production order is not valid.");

  const lots = (await lotsWithFree(orgId, ids)).sort(byAge);
  if (lots.length !== ids.length) fail("One of the lots was not found.");
  const empty = lots.find(l => l.status !== "Open");
  if (empty) fail(`Lot ${empty.lotNo ?? ""} is empty.`);
  const owners = new Set(lots.map(l => l.ownerPartyId ?? "own"));
  if (owners.size > 1) fail("These lots belong to different owners. A batch cannot mix our own stock with a customer's, or two customers'.");
  // Goods in a dye lot are batched from the dye lot, or the same goods would be planned twice.
  await assertNotInDyeLot(orgId, ids, "Plan their batches from the Dye Lots page.");
  const ownerPartyId = lots[0].ownerPartyId ?? null;

  const wcIds = [...new Set(reqs.map(r => String(r.workCentreId)))];
  const wcs = await db.select().from(workCentres).where(and(eq(workCentres.orgId, orgId), inArray(workCentres.id, wcIds)));
  const wcById = new Map(wcs.map(w => [w.id, w]));
  reqs.forEach((r, i) => {
    const w = wcById.get(String(r.workCentreId));
    if (!w) fail(`Batch ${i + 1}: choose a machine.`);
    if (w!.status !== "Active") fail(`Batch ${i + 1}: ${w!.name} is inactive.`);
    if (r.plannedStart && !isDay(r.plannedStart)) fail(`Batch ${i + 1}: the planned date must be a real day (YYYY-MM-DD).`);
    if (r.note && String(r.note).length > 255) fail(`Batch ${i + 1}: the note is too long.`);
  });
  if (input.moId) {
    const mo = await db.execute(sql`select 1 from manufacturing_orders where id = ${String(input.moId)} and org_id = ${orgId} limit 1`);
    if (!((mo as any).rows ?? mo).length) fail("That production order was not found.");
  }

  const rolls = await freeRollsOf(orgId, ids);
  if (!rolls.length && reqs.some(r => r.rollIds?.length)) fail("Those rolls are no longer free: they are in another batch, or the list was removed. Ask for the suggestion again.");
  const got = rolls.length
    ? drawsFromRolls(reqs.map(r => (Array.isArray(r.rollIds) ? r.rollIds.map(String) : undefined)), rolls, new Map(lots.map(l => [l.id, Math.max(l.free, 0)])))
    : null;
  if (got?.error) fail(got.error);
  const qtys = got?.draws ? got.draws.map(d => roundQty(d.reduce((s, x) => s + x.qty, 0))) : reqs.map(r => roundQty(Number(r.qty)));
  const chk = checkLoads(roundQty(qtys.reduce((s, q) => s + (Number.isFinite(q) ? q : 0), 0)),
    reqs.map((r, i) => ({ qty: qtys[i], limits: limitsOf(wcById.get(String(r.workCentreId))!), label: `Batch ${i + 1} (${wcById.get(String(r.workCentreId))!.name})` })));
  if (chk.errors.length) fail(chk.errors[0]);

  const filled = got?.draws ?? assignSources(reqs.map((r, i) => ({ qty: qtys[i], lotId: r.lotId ? String(r.lotId) : null })), lots.map(l => ({ lotId: l.id, free: Math.max(l.free, 0) })));
  if (!filled) {
    const avail = roundQty(lots.reduce((s, l) => s + Math.max(l.free, 0), 0));
    fail(`The batches need ${roundQty(qtys.reduce((s, q) => s + q, 0))} but only ${avail} of these lots is free. The rest is allocated to orders or already planned in other batches.`);
  }

  const batchNos: string[] = [];
  for (let i = 0; i < reqs.length; i++) batchNos.push(await nextDocNumber(orgId, "ProcessBatch"));
  const now = new Date();
  const batches = await db.insert(processBatches).values(reqs.map((r, i) => ({
    orgId, batchNo: batchNos[i], workCentreId: String(r.workCentreId), moId: input.moId ?? null, seq: i + 1,
    plannedQty: qtys[i].toFixed(6), status: "Planned", plannedStart: r.plannedStart || null, ownerPartyId,
    note: r.note?.toString().trim() || null, createdBy: actorId, createdAt: now, updatedAt: now,
  })) as any).returning({ id: processBatches.id, batchNo: processBatches.batchNo });

  const batchIds = batches.map(b => b.id);
  try {
    await db.insert(processBatchLots).values(batches.flatMap((b, i) => filled![i].map(s => ({
      orgId, batchId: b.id, lotId: s.lotId, qty: s.qty.toFixed(6),
    }))) as any);
    for (let i = 0; rolls.length && i < batches.length; i++) {
      if (!await claimRolls(orgId, batches[i].id, reqs[i].rollIds!.map(String))) fail("Some of these rolls were planned by someone else at the same time. Nothing was planned; try again.");
    }
    // A plan made at the same moment may have booked the same quantity: undo ours rather than stand over-booked.
    // Only lots this plan drew from, and only if they were fine before it: a lot that was already negative for
    // another reason must not make a plan from other lots fail.
    const touched = new Set(filled!.flat().map(s => s.lotId));
    const before = new Map(lots.map(l => [l.id, l.free]));
    const check = await lotsWithFree(orgId, [...touched]);
    const over = check.find(l => l.free < -QTY_EPSILON && (before.get(l.id) ?? 0) >= -QTY_EPSILON);
    if (over) fail(`Lot ${over.lotNo ?? ""} was planned by someone else at the same time and no longer has enough free. Nothing was planned; try again.`);
  } catch (e) {
    console.error("[batches] planning failed; removing the batches this call created", e);
    try { await db.delete(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, batchIds))); }
    catch (cleanup) { console.error("[batches] COULD NOT remove the batches after a failed plan; delete these batches:", batchIds, cleanup); }
    throw e;
  }
  return { loads: batches.map((b, i) => ({ id: b.id, batchNo: b.batchNo, qty: qtys[i], sources: filled![i] })) };
}

export interface LoadFilter { status?: string | null; workCentreId?: string | null; lotId?: string | null; ownerPartyId?: string | null; noDyeLot?: boolean }

/** Loads with their machine, owner and the lots each draws from. */
export async function listLoads(orgId: string, f: LoadFilter = {}) {
  const conds = [eq(processBatches.orgId, orgId)];
  if (f.ownerPartyId) conds.push(eq(processBatches.ownerPartyId, f.ownerPartyId));
  if (f.noDyeLot) conds.push(sql`${processBatches.dyeLotId} is null`);
  if (f.status) conds.push(eq(processBatches.status, f.status));
  if (f.workCentreId) { if (!isUuid(f.workCentreId)) fail("That machine is not valid."); conds.push(eq(processBatches.workCentreId, f.workCentreId)); }
  // Filtered in SQL, before the cap, so a lot's loads are never lost behind the newest 1,000 of others.
  if (f.lotId) {
    if (!isUuid(f.lotId)) fail("That lot is not valid.");
    conds.push(sql`exists (select 1 from process_batch_lots pl where pl.batch_id = ${processBatches.id} and pl.lot_id = ${f.lotId})`);
  }
  const rows = await db.select({
    id: processBatches.id, batchNo: processBatches.batchNo, status: processBatches.status, plannedQty: processBatches.plannedQty,
    plannedStart: processBatches.plannedStart, note: processBatches.note, seq: processBatches.seq, moId: processBatches.moId,
    startedAt: processBatches.startedAt, endedAt: processBatches.endedAt,
    workCentreId: processBatches.workCentreId, machine: workCentres.name, maxLoad: workCentres.maxLoad, cycleHours: workCentres.cycleHours, loadUom: workCentres.loadUom,
    ownerPartyId: processBatches.ownerPartyId, ownerName: parties.name,
    formulaId: processBatches.formulaId, formulaSnapshot: processBatches.formulaSnapshot, dyeLotId: processBatches.dyeLotId, dyeLotNo: dyeLots.dyeLotNo, colour: shades.colour, depth: shades.depth, drainedAt: processBatches.drainedAt,
    consumedAt: processBatches.consumedAt, actuals: processBatches.ingredientActuals,
  }).from(processBatches)
    .leftJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).leftJoin(shades, eq(shades.id, dyeLots.shadeId))
    .innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
    .where(and(...conds)).orderBy(desc(processBatches.createdAt), asc(processBatches.seq)).limit(1000);

  const ids = rows.map(r => r.id);
  const srcs = ids.length ? await db.select({
    batchId: processBatchLots.batchId, lotId: processBatchLots.lotId, qty: processBatchLots.qty,
    lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name,
  }).from(processBatchLots)
    .innerJoin(inventoryLots, eq(inventoryLots.id, processBatchLots.lotId))
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, ids))) : [];
  const by = new Map<string, typeof srcs>();
  for (const s of srcs) by.set(s.batchId, [...(by.get(s.batchId) ?? []), s]);

  const extras = await loadExtras(orgId, rows);
  const cards = await cardsByBatch(orgId, ids);
  const rollCounts = await rollCountByBatch(orgId, ids);
  // Finished goods still here: what came out, less what was delivered and what a re-dye took back to a machine.
  const done = rows.filter(r => r.status === "Done").map(r => r.id);
  const gone = new Map<string, number>();
  if (done.length) {
    const [sent, redyed] = await Promise.all([
      db.select({ id: customerDeliveryLines.batchId, kg: sql<string>`sum(${customerDeliveryLines.qtyOut})` }).from(customerDeliveryLines)
        .innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
        .where(and(eq(customerDeliveryLines.orgId, orgId), eq(customerDeliveries.status, "Posted"), inArray(customerDeliveryLines.batchId, done))).groupBy(customerDeliveryLines.batchId),
      db.select({ id: processBatches.rerunOfId, kg: sql<string>`sum(${processBatches.plannedQty})` }).from(processBatches)
        .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.rerunOfId, done), eq(processBatches.fromReturn, false), sql`${processBatches.status} <> 'Cancelled'`)).groupBy(processBatches.rerunOfId),
    ]);
    for (const x of [...sent, ...redyed]) if (x.id) gone.set(x.id, (gone.get(x.id) ?? 0) + num(x.kg));
  }
  return rows.map(({ formulaSnapshot, actuals, consumedAt, ...r }) => {
    const max = r.maxLoad == null ? null : num(r.maxLoad);
    const snap = formulaSnapshot as { code?: string; version?: number; name?: string } | null;
    return {
      ...r, ...extras.get(r.id), ...(cards.get(r.id) ?? { shade: null, promisedDate: null }), rollCount: rollCounts.get(r.id) ?? 0,
      weighed: !!consumedAt || allWeighed(formulaSnapshot, actuals), consumed: !!consumedAt,
      left: r.status === "Done" ? Math.max(0, roundQty(num(extras.get(r.id)?.outQty ?? r.plannedQty) - (gone.get(r.id) ?? 0))) : null,
      formula: snap ? { code: snap.code ?? "", version: snap.version ?? 1, name: snap.name ?? "" } : null,
      plannedQty: num(r.plannedQty), maxLoad: max, cycleHours: r.cycleHours == null ? null : num(r.cycleHours),
      loadFactor: loadFactor(num(r.plannedQty), max),
      sources: (by.get(r.id) ?? []).map(s => ({ lotId: s.lotId, lotNo: s.lotNo, sourceLotNo: s.sourceLotNo, itemName: s.itemName, qty: num(s.qty) })),
    };
  });
}

const NEXT: Record<string, string[]> = { Planned: ["Running", "Cancelled"], Running: ["Done", "Cancelled"], Done: [], Cancelled: [] };

/** Move a load along: Planned -> Running -> Done, or cancel it (which frees its lots). A finished load is final. */
export async function setLoadStatus(orgId: string, id: string, to: string) {
  if (!isUuid(id)) fail("Batch not found.");
  const [b] = await db.select().from(processBatches).where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) fail("Batch not found.");
  if (!(NEXT[b!.status] ?? []).includes(to)) fail(`A ${b!.status.toLowerCase()} batch cannot become ${to.toLowerCase()}.`);
  if (to === "Cancelled" && b!.drainedAt) fail("The bath has been drained: this batch has been dyed and cannot be cancelled. Finish its steps, or re-dye it afterwards.");
  const set: Record<string, unknown> = { status: to, updatedAt: new Date() };
  if (to === "Running") set.startedAt = new Date();
  if (to === "Done") set.endedAt = new Date();
  // A machine runs no more loads at once than it has identical units. Checked before the claim, then again after it.
  const machine = to === "Running" ? await machineRun(orgId, b!.workCentreId, id) : null;
  if (machine && machineIsFull(machine.others.length, machine.units)) fail(busyMessage(machine));
  // Claim the transition in the statement itself, so two clicks cannot both move it.
  const done = await db.update(processBatches).set(set as any)
    .where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId), eq(processBatches.status, b!.status),
      to === "Cancelled" ? sql`${processBatches.drainedAt} is null` : sql`true`)).returning({ id: processBatches.id });
  if (!done.length) fail("That batch was changed by someone else. Reload and try again.");
  if (to === "Running") {
    // neon-http has no transactions: two starts at the same instant can both pass the check above. Whoever finds the
    // machine over-booked puts their own load back to Planned, so at most `units` ever stay running.
    const after = await machineRun(orgId, b!.workCentreId, id);
    if (after && after.others.length + 1 > after.units) {
      await db.update(processBatches).set({ status: "Planned", startedAt: null, updatedAt: new Date() } as any)
        .where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId), eq(processBatches.status, "Running")));
      fail(busyMessage(after));
    }
  }
  return { id, status: to };
}

/** The other loads running on this load's machine, and how many identical units it has. */
async function machineRun(orgId: string, workCentreId: string, exceptId: string) {
  const [wc] = await db.select({ name: workCentres.name, units: workCentres.parallelUnits }).from(workCentres)
    .where(and(eq(workCentres.id, workCentreId), eq(workCentres.orgId, orgId))).limit(1);
  const others = await db.select({ batchNo: processBatches.batchNo }).from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.workCentreId, workCentreId), eq(processBatches.status, "Running"), sql`${processBatches.drainedAt} is null`, sql`${processBatches.id} <> ${exceptId}`));
  return { name: wc?.name ?? "This machine", units: num(wc?.units) || 1, others: others.map(o => o.batchNo ?? "another batch") };
}

const busyMessage = (m: { name: string; units: number; others: string[] }) =>
  `${m.name} is already running ${m.others.join(", ")}${m.units > 1 ? ` (all ${m.units} units are busy)` : ""}. Finish that batch first.`;
