/** Pre-flight, clean-down and chemical cover, database half. Reads stock; never moves or reserves it. */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  batchSteps, dyeLots, inventoryLots, lotReceiving, processBatches, processBatchLots, receivingSettings, shades, workCentres,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { dyeLotDetail } from "@/lib/dyeing/dye-lot-server";
import { STEP_LABELS } from "@/lib/dyeing/routes";
import { preflight, requiresLabDip, shortages, needsCleanDown, type Need } from "@/lib/dyeing/preflight";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const num = (v: unknown) => Number(v ?? 0);

export async function dyeSettings(orgId: string) {
  const [row] = await db.select().from(receivingSettings).where(eq(receivingSettings.orgId, orgId)).limit(1);
  return { labDipProcesses: row?.labDipProcesses ?? null, chemLeadDays: row?.chemLeadDays ?? 2 };
}

export type BatchShade = { shadeId: string; depth: string | null; colour: string | null; name: string | null; dyeLotId: string | null; processes: string[] | null; labDip: string | null; isSample: boolean };

/** The shade of each batch: its dye lot's, else that of the received lots in it. */
export async function shadeByBatch(orgId: string, batchIds: string[]): Promise<Map<string, BatchShade>> {
  const out = new Map<string, BatchShade>();
  if (!batchIds.length) return out;
  const fromLot = await db.select({
    id: processBatches.id, dyeLotId: dyeLots.id, shadeId: shades.id, colour: shades.colour, depth: shades.depth, name: shades.name, processes: dyeLots.processes, labDip: dyeLots.labDip, isSample: dyeLots.isSample,
  }).from(processBatches).innerJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).innerJoin(shades, eq(shades.id, dyeLots.shadeId))
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, batchIds)));
  for (const r of fromLot) out.set(r.id, { shadeId: r.shadeId, colour: r.colour, depth: r.depth, name: r.name, dyeLotId: r.dyeLotId, processes: r.processes, labDip: r.labDip, isSample: !!r.isSample });
  const rest = batchIds.filter(id => !out.has(id));
  if (rest.length) {
    const rows = await db.select({ id: processBatchLots.batchId, shadeId: shades.id, colour: shades.colour, depth: shades.depth, name: shades.name }).from(processBatchLots)
      .innerJoin(lotReceiving, eq(lotReceiving.lotId, processBatchLots.lotId)).innerJoin(shades, eq(shades.id, lotReceiving.shadeId))
      .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, rest)));
    for (const r of rows) out.set(r.id, { shadeId: r.shadeId, colour: r.colour, depth: r.depth, name: r.name, dyeLotId: null, processes: null, labDip: null, isSample: false });
  }
  return out;
}

/** The last shade each machine ran since it was last cleaned down. */
export async function lastShadeByMachine(orgId: string, exceptBatchId: string | null) {
  const rows = await db.select({ id: processBatches.id, wc: processBatches.workCentreId, at: processBatches.startedAt, cleaned: workCentres.boiledOutAt })
    .from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.status, ["Running", "Done"]), isNotNull(processBatches.startedAt)))
    .orderBy(desc(processBatches.startedAt)).limit(500);
  const last = new Map<string, string>();
  for (const r of rows) {
    if (r.id === exceptBatchId || last.has(r.wc) || (r.cleaned && r.at! <= r.cleaned)) continue;
    last.set(r.wc, r.id);
  }
  const shadesOf = await shadeByBatch(orgId, [...last.values()]);
  return new Map([...last].map(([wc, id]) => [wc, shadesOf.get(id) ?? null]));
}

type Line = { itemId: string; itemName: string; qty: number };
const linesOf = (snapshot: unknown) => ((snapshot as { lines?: Line[] } | null)?.lines ?? []);

/** For these batches, which ingredients free own stock cannot cover, earliest batch first. */
export async function chemicalShortages(orgId: string, batches: { id: string; day: string; snapshot: unknown }[]) {
  const needs: Need[] = batches.flatMap(b => linesOf(b.snapshot).map(l => ({ batchId: b.id, day: b.day, itemId: l.itemId, name: l.itemName, qty: num(l.qty) })));
  if (!needs.length) return new Map<string, string[]>();
  const itemIds = [...new Set(needs.map(n => n.itemId))];
  // Our own stock only: a customer's goods are never an ingredient source.
  const lots = await db.select({ id: inventoryLots.id, itemId: inventoryLots.itemId, qty: inventoryLots.remainingQty }).from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.itemId, itemIds), eq(inventoryLots.status, "Open"), sql`${inventoryLots.ownerPartyId} is null`))
    .orderBy(asc(inventoryLots.receivedDate));
  const held = await allocatedByLot(orgId, lots.map(l => l.id), null);
  const free = new Map<string, number>();
  for (const l of lots) free.set(l.itemId, (free.get(l.itemId) ?? 0) + Math.max(0, num(l.qty) - (held.get(l.id) ?? 0)));
  return shortages(needs, free);
}

async function batchOf(orgId: string, batchId: string) {
  if (!isUuid(batchId)) fail("Batch not found.");
  const [row] = await db.select({ b: processBatches, w: workCentres }).from(processBatches)
    .innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId))).limit(1);
  return row ?? fail("Batch not found.");
}

/** Steps each line of this batch needs before the bath that nobody has recorded. */
async function preDyePending(orgId: string, batchId: string, dyeLotId: string | null) {
  if (!dyeLotId) return [];
  const [lot, shares, done] = await Promise.all([
    dyeLotDetail(orgId, dyeLotId),
    db.select({ lotId: processBatchLots.lotId }).from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), eq(processBatchLots.batchId, batchId))),
    db.select().from(batchSteps).where(and(eq(batchSteps.orgId, orgId), eq(batchSteps.batchId, batchId))),
  ]);
  return shares.flatMap(s => {
    const line = lot.lines.find(l => l.lotId === s.lotId);
    if (!line) return [];
    return line.route.slice(0, line.route.indexOf("dye"))
      .filter(step => !done.some(d => d.lotId === s.lotId && d.step === step))
      .map(step => `${STEP_LABELS[step]} (${line.label})`);
  });
}

/** Everything worth knowing before a batch is started. */
export async function preflightFor(orgId: string, batchId: string) {
  const { b, w } = await batchOf(orgId, batchId);
  const [shade, settings, last, short] = await Promise.all([
    shadeByBatch(orgId, [batchId]), dyeSettings(orgId), lastShadeByMachine(orgId, batchId),
    chemicalShortages(orgId, [{ id: batchId, day: b.plannedStart ?? "", snapshot: b.formulaSnapshot }]),
  ]);
  const mine = shade.get(batchId), before = last.get(w.id);
  const darker = before && needsCleanDown(before.depth, mine?.depth);
  const min = w.minLoad == null ? null : num(w.minLoad);
  const preDye = await preDyePending(orgId, batchId, mine?.dyeLotId ?? null);
  const got = preflight({
    labDipBlocks: !!mine && !mine.isSample && mine.labDip === "pending" && requiresLabDip(mine.processes, settings.labDipProcesses),
    hasFormula: !!b.formulaId,
    short: short.get(batchId) ?? [],
    previousDarker: darker ? before!.name : null,
    underMin: min != null && num(b.plannedQty) < min ? min : null,
    depthNotAllowed: mine?.depth && w.shadeDepths?.length && !w.shadeDepths.includes(mine.depth) ? mine.depth : null,
    preDyePending: preDye,
  });
  return { batchId, batchNo: b.batchNo, status: b.status, machineId: w.id, machine: w.name, cleanDown: !!darker, preDye: preDye.length > 0, ...got };
}

/**
 * The gate every start goes through. A block stops it unless an admin gives a reason, which is kept on the batch.
 */
export async function assertCanStart(orgId: string, batchId: string, isAdmin: boolean, overrideReason: unknown) {
  const got = await preflightFor(orgId, batchId);
  if (!got.blocks.length) return;
  const reason = String(overrideReason ?? "").trim().slice(0, 255);
  if (!isAdmin) fail(`${got.blocks.join(" ")} An admin can override.`);
  if (!reason) fail(`${got.blocks.join(" ")} Give a reason to start anyway.`);
  await db.update(processBatches).set({ startOverrideReason: reason, updatedAt: new Date() } as any)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId), eq(processBatches.status, "Planned")));
}

/** The machine has been cleaned down: its last shade no longer counts. */
export async function recordCleanDown(orgId: string, batchId: string) {
  const { w } = await batchOf(orgId, batchId);
  await db.update(workCentres).set({ boiledOutAt: new Date(), updatedAt: new Date() }).where(and(eq(workCentres.orgId, orgId), eq(workCentres.id, w.id)));
  return preflightFor(orgId, batchId);
}
